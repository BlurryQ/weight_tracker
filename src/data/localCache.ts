import { PERSISTED_KEYS, type PersistedState } from '../store/types'
import { queueLength } from './queue'

const CACHE_KEY = 'wt.v1'

export function saveSnapshot(state: PersistedState): void {
  try {
    const snapshot = {} as PersistedState
    for (const key of PERSISTED_KEYS) {
      // @ts-expect-error -- copying a known-matching key/value pair between identically typed objects
      snapshot[key] = state[key]
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(snapshot))
  } catch {
    // localStorage can throw (private mode, quota) — the in-memory state is still correct,
    // it just won't survive a reload. Nothing else to do here.
  }
}

export function loadSnapshot(): Partial<PersistedState> | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    return JSON.parse(raw) as Partial<PersistedState>
  } catch {
    return null
  }
}

/** Whether this device holds anything a sign-out must not lock the user out of: a cached snapshot
 * (written on every persisted-state change, so any device that has ever run the app past sign-in
 * has one) or writes still queued for upload. Only a device with neither — a fresh install — gets
 * the full-screen sign-in gate; everything else keeps working locally while signed out (see
 * AuthGate). Deliberately coarse: a snapshot holding only default settings still counts, since
 * telling "defaults" from "chose these" isn't possible and erring towards access is harmless. */
export function hasLocalData(): boolean {
  const snapshot = loadSnapshot()
  return (snapshot !== null && Object.keys(snapshot).length > 0) || queueLength() > 0
}
