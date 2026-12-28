import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'
import { syncHealthConnect } from '../data/healthConnect'
import { useAuth } from '../data/AuthGate'
import { createSyncCoordinator } from '../data/syncCoordinator'
import { loadSnapshot, saveSnapshot } from '../data/localCache'
import { settingsFrom } from '../data/merge'
import { deadLetterCount, enqueue, queueLength } from '../data/queue'
import { knownMacros } from '../lib/nutrition'
import { changedPhaseRows, phasePayload } from '../lib/math'
import { reducer, type Action } from './reducer'
import { initialState, type AppState } from './types'

const SETTINGS_ACTION_TYPES = new Set<Action['type']>([
  'SET_WEEKLY_TARGET',
  'SET_PROTEIN_TARGET',
  'SET_UNIT',
  'SET_TREND_WINDOW',
  'SET_TREND_WINDOW_MODE',
  'SET_SOLVE_MODE',
  'SET_TARGET_LBS',
  'SAVE_TARGET',
  'SET_TARGET_WEEKS',
  'SET_PHASE_WEEK',
])

/** Queues the sync side effects implied by one action, using the action's own payload for
 * entry writes, a diff of phaseLog for phase writes, and the freshly-reduced `next` state for
 * whole-settings writes. Every persisted-state action also re-saves the local snapshot, keeping
 * the cache authoritative for instant offline reads on the next boot. */
function queueSideEffects(action: Action, prev: AppState, next: AppState) {
  switch (action.type) {
    case 'SAVE_ENTRY':
      enqueue({ op: 'upsert_entry', payload: { date: action.date, lbs: action.lbs } })
      break
    case 'DELETE_ENTRY':
      enqueue({ op: 'delete_entry', payload: { date: action.date } })
      break
    case 'MERGE_NUTRITION':
      // The reducer already dropped an empty list; here we mirror each changed day to Supabase.
      for (const n of action.entries) {
        enqueue({ op: 'upsert_nutrition', payload: { date: n.date, kcal: n.kcal, ...knownMacros(n) } })
      }
      break
    case 'SET_PHASE':
    case 'RESTART_PHASE':
    case 'COMMIT_PHASE_CHANGE':
    case 'UNDO_PHASE_CHANGE': {
      for (const p of changedPhaseRows(prev.phaseLog, next.phaseLog)) enqueue({ op: 'upsert_phase', payload: phasePayload(p) })
      enqueue({ op: 'upsert_settings', payload: settingsFrom(next) })
      break
    }
    case 'LOG_FOLDED_WEEK': {
      for (const p of changedPhaseRows(prev.phaseLog, next.phaseLog)) enqueue({ op: 'upsert_phase', payload: phasePayload(p) })
      // phase is untouched by design; phaseStart only moves when the tag displaced the current
      // phase's start week to next Monday.
      if (next.phaseStart !== prev.phaseStart) enqueue({ op: 'upsert_settings', payload: settingsFrom(next) })
      break
    }
    default:
      if (SETTINGS_ACTION_TYPES.has(action.type)) {
        enqueue({ op: 'upsert_settings', payload: settingsFrom(next) })
      }
  }
  saveSnapshot(next)
}

interface AppContextValue {
  state: AppState
  dispatch: (action: Action) => void
}

const AppContext = createContext<AppContextValue | null>(null)

export function AppProvider({ children }: { children: ReactNode }) {
  const { auth } = useAuth()
  const [state, reactDispatch] = useReducer(reducer, undefined, () => {
    const base = initialState()
    const cached = loadSnapshot()
    // A genuinely fresh install boots empty — no auto-seeded history. (This used to default to
    // one person's real weigh-in data via a "Reset to the CSV import" feature; removed entirely
    // since that data had no business shipping in every install of this codebase.)
    // The queue counts are read once here so a boot with unsent writes shows them from the first
    // frame; from then on the coordinator's watchQueue keeps them current.
    const hydrated = cached ? { ...base, ...cached } : base
    return { ...hydrated, pendingCount: queueLength(), deadLetterCount: deadLetterCount() }
  })

  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])

  // Created once (lazy useState, so no ref is read during render); it holds the sync bookkeeping
  // (auth, last round-trip, in-flight generation) that has to survive re-renders. Reads state
  // through stateRef and talks back through reactDispatch — except hydrate, which goes through
  // the custom dispatch below so a merged snapshot is saved to the local cache and its queued
  // uploads get drained. That's reached via dispatchRef since dispatch itself closes over the
  // coordinator; hydrate only ever runs after an awaited pull, long after the effect sets it.
  const dispatchRef = useRef<(action: Action) => void>(() => {})
  const [coordinator] = useState(() =>
    createSyncCoordinator({
      getLocal: () => stateRef.current,
      hydrate: (merged) => dispatchRef.current({ type: 'HYDRATE', state: merged }),
      emit: reactDispatch,
      isOnline: () => navigator.onLine,
    }),
  )

  // Every write drains straight away — the coordinator skips it while offline, signed out,
  // mismatched or not yet sure of the session, and the write just stays queued (and counted in
  // pendingCount, so the dot says so) until a later sync sends it.
  const dispatch = useCallback(
    (action: Action) => {
      const prev = stateRef.current
      const next = reducer(prev, action)
      stateRef.current = next
      reactDispatch(action)
      queueSideEffects(action, prev, next)
      void coordinator.drain()
    },
    [coordinator],
  )
  useEffect(() => {
    dispatchRef.current = dispatch
  }, [dispatch])

  useEffect(() => coordinator.watchQueue(), [coordinator])

  // Auth drives sync: boot (AuthGate's first answer), sign-in after a soft sign-out, a token that
  // finally refreshed, and sign-out (which stops it). setAuth no-ops when nothing changed, so
  // StrictMode's double effect run is harmless.
  useEffect(() => {
    void coordinator.setAuth(auth)
  }, [coordinator, auth])

  // Pull + merge + drain again on regained connectivity and on every foreground — a boot-time
  // failure (e.g. no network yet) would otherwise never get another attempt. Same triggers the
  // Health Connect sync below uses.
  useEffect(() => {
    const run = () => void coordinator.sync()
    const onVisible = () => {
      if (document.visibilityState === 'visible') run()
    }
    window.addEventListener('online', run)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', run)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [coordinator])

  // Pull recent daily calorie totals out of Health Connect on boot and whenever the app comes
  // back to the foreground (your calorie-tracking app may have logged more since). Goes through
  // the custom `dispatch` so changed days are queued to Supabase. No-op off Android. The per-meal
  // ops are enqueued after that dispatch's drain has already started, so drain once more when the
  // read finishes — otherwise a day whose meals alone changed would sit queued (amber dot) until
  // the next action or foreground.
  useEffect(() => {
    const run = () =>
      void syncHealthConnect(stateRef.current.nutrition, dispatch).then(() => coordinator.drain())
    run()
    const onVisible = () => {
      if (document.visibilityState === 'visible') run()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [dispatch, coordinator])

  const value = useMemo(() => ({ state, dispatch }), [state, dispatch])

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used within AppProvider')
  return ctx
}
