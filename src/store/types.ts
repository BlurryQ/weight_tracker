import type { NutritionEntry } from '../lib/energy'
import type { Entry, PhaseLogEntry, PhaseName, TrendWindowMode } from '../lib/math'

export type Screen = 'today' | 'trends' | 'history' | 'setup' | 'lab'
export type Unit = 'lb' | 'kg'
export type SolveMode = 'weight' | 'date'
export type TrendWindow = 8 | 13 | 26 | 52 | 99
export type { TrendWindowMode }

/** Where sync stands with respect to the account, as resolved by data/syncCoordinator.ts:
 * - 'unknown': haven't heard yet, or supabase-js couldn't tell (getSession errored — usually an
 *   expired token that couldn't be refreshed offline). Pulls are tried (they fail honestly);
 *   drains wait for a confirmed session.
 * - 'signed-in': a session, belonging to the user this device's data belongs to.
 * - 'signed-out': genuinely no session. Nothing is sent or fetched; the app runs locally.
 * - 'mismatch': signed in, but as a different user than the local data belongs to — sync is
 *   paused so one account's local rows never get pushed into another's.
 * - 'local-only': Supabase isn't configured at all (dev mode, no .env.local). */
export type SyncAuth = 'unknown' | 'signed-in' | 'signed-out' | 'mismatch' | 'local-only'

/** The result of the most recent real server round-trip (a pull, or a drain that actually sent
 * something), in this app session. 'ok' is the "lastSyncOk" flag: set only by success, cleared by
 * any later transient failure — success is never inferred from the absence of failure. 'none'
 * until the first round-trip (and again after an auth change), which reads as "checking". */
export type ServerContact = 'none' | 'ok' | 'failed'

/** State persisted to local cache and, once synced, to Supabase. */
export interface PersistedState {
  entries: Entry[]
  /** Daily calories-consumed totals from Health Connect (your calorie-tracking app writes them
   * there). Read-through cache of the `daily_nutrition` table; empty on platforms without Health
   * Connect. */
  nutrition: NutritionEntry[]
  phase: PhaseName
  phaseStart: string
  phaseLog: PhaseLogEntry[]
  weeklyTarget: number
  unit: Unit
  trendWindow: TrendWindow
  /** 'weeks' uses `trendWindow` as-is; 'phaseStart'/'lastDeload' scope the chart's window to a
   * phase-log anchor instead (see `phaseAnchoredShowN`) — `trendWindow` is ignored in those. */
  trendWindowMode: TrendWindowMode
  solveMode: SolveMode
  targetLbs: number
  targetWeeks: number
  /** Protein target for the Lab's Macros page, always stored in g per lb (shown in g/kg when
   * unit is kg). Floor 0.70, DB sanity cap 3.0 — see normaliseProteinTarget in lib/macros. */
  proteinTargetPerLb: number
}

/** UI-only state — never persisted, never synced. */
export interface UiState {
  screen: Screen
  sheet: string | 'target' | null
  keypadValue: string
  /** True right after opening the sheet on a day/target that already has a value — the first
   * keypad tap overtypes it instead of appending, like a pre-selected text field. */
  keypadPristine: boolean
  openWeek: string | null
  /** Which #8 series row (MaintenanceTrendModule), if any, is expanded inline — same
   * single-open-key pattern as `openWeek`, kept as its own field rather than reused: both are
   * keyed on ISO Monday dates (the series shares History's week grid), so sharing one field would
   * let a History week row and an unrelated Energy-trend series row expand together just because
   * they land on the same Monday. */
  openMaintenanceWindow: string | null
  toast: string | null
  /** The inputs the Today sync dot derives its status from (store/syncStatus.ts). All of them
   * are pushed in by data/syncCoordinator.ts — the queue counts mirror localStorage via
   * onQueueChange, so nothing reads storage during render. */
  syncAuth: SyncAuth
  serverContact: ServerContact
  /** Writes queued on this device, not yet accepted by the server. */
  pendingCount: number
  /** Writes the server permanently rejected (parked in the dead-letter list, never deleted). */
  deadLetterCount: number
  /** A drain is in flight. While it is, queued writes are being sent rather than stuck, so they
   * don't flip the dot to "not synced" — otherwise every save would flash it for a few hundred
   * ms. A drain that fails sets serverContact to 'failed', which does. */
  draining: boolean
  /** True once the initial local/remote hydration has completed. */
  hydrated: boolean
  /** A phase tapped on Setup's grid but not yet committed — STAGE_PHASE sets this,
   * COMMIT_PHASE_CHANGE applies it. Lets a mistap be caught before it starts a real phase. */
  pendingPhase: PhaseName | null
  /** The phase/phaseStart/phaseLog/weeklyTarget a COMMIT_PHASE_CHANGE just replaced, kept just
   * long enough for UNDO_PHASE_CHANGE to restore it (cleared together with the toast that offers it). */
  phaseUndo: { phase: PhaseName; phaseStart: string; phaseLog: PhaseLogEntry[]; weeklyTarget: number } | null
  /** Trends' Weight/Energy mode — global (not component) state because Home's Energy card needs
   * to set it from outside when it navigates to Trends. Local-only: deliberately not in
   * PersistedState/PERSISTED_KEYS, same "don't sync this" call already made for the PHASE
   * fit-span toggle, just promoted from component state to UiState since it now has to survive a
   * screen change. */
  trendsView: 'weight' | 'energy'
}

export type AppState = PersistedState & UiState

export const PERSISTED_KEYS: (keyof PersistedState)[] = [
  'entries',
  'nutrition',
  'phase',
  'phaseStart',
  'phaseLog',
  'weeklyTarget',
  'unit',
  'trendWindow',
  'trendWindowMode',
  'solveMode',
  'targetLbs',
  'targetWeeks',
  'proteinTargetPerLb',
]

export function initialState(): AppState {
  const today = new Date().toISOString().slice(0, 10)
  return {
    entries: [],
    nutrition: [],
    phase: 'Cut',
    phaseStart: today,
    phaseLog: [{ start: today, name: 'Cut', kind: 'phase' }],
    weeklyTarget: -1.0,
    unit: 'lb',
    trendWindow: 26,
    trendWindowMode: 'weeks',
    solveMode: 'weight',
    targetLbs: 175,
    targetWeeks: 6,
    proteinTargetPerLb: 1.0,
    screen: 'today',
    sheet: null,
    keypadValue: '',
    keypadPristine: false,
    openWeek: null,
    openMaintenanceWindow: null,
    toast: null,
    syncAuth: 'unknown',
    serverContact: 'none',
    pendingCount: 0,
    deadLetterCount: 0,
    draining: false,
    hydrated: false,
    pendingPhase: null,
    phaseUndo: null,
    trendsView: 'weight',
  }
}
