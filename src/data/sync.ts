import {
  deleteEntry,
  fetchAll,
  upsertDailyNutrition,
  upsertEntry,
  upsertMealNutrition,
  upsertPhaseLogEntry,
  upsertSettings,
  SIGNED_OUT,
  type RemoteSnapshot,
} from './api'
import { recordMealDaySent } from './mealFingerprints'
import { peekAll, recordPermanentFailure, remove, type QueueOp } from './queue'

async function applyOp(op: QueueOp): Promise<void> {
  switch (op.op) {
    case 'upsert_entry':
      return upsertEntry(op.payload.date, op.payload.lbs)
    case 'delete_entry':
      return deleteEntry(op.payload.date)
    case 'upsert_nutrition':
      return upsertDailyNutrition(op.payload)
    case 'upsert_meal_nutrition':
      return upsertMealNutrition(op.payload)
    case 'upsert_phase':
      return upsertPhaseLogEntry(op.payload.start, op.payload.name, op.payload.kind)
    case 'upsert_settings':
      return upsertSettings(op.payload)
  }
}

/** True only when the server definitively rejected the write itself: a Postgres data/constraint
 * violation (22xxx/23xxx) or an HTTP 4xx other than auth (401/403) and retry-later (408/429).
 * Network errors, timeouts, 5xx and anything unrecognised are transient — retrying is always safe,
 * dropping never is. */
export function isPermanentError(err: unknown): boolean {
  const { status, code } = (err ?? {}) as { status?: unknown; code?: unknown }
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return ![401, 403, 408, 429].includes(status)
  }
  return typeof code === 'string' && /^2[23]\d{3}$/.test(code)
}

const REQUEST_TIMEOUT_MS = 30_000

/** A hung request would otherwise hold the drain guard forever; a timeout counts as transient. */
function withTimeout(p: Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('sync request timed out')), REQUEST_TIMEOUT_MS)
    p.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

let draining = false

/** What one drainQueue call amounts to, for the sync status:
 * - 'sent': at least one write reached the server and was answered (accepted, or rejected for
 *   good and dead-lettered), and the queue is now empty. A real round-trip — the only drain
 *   result that counts as server contact.
 * - 'idle': the queue was already empty, so nothing was sent. Says nothing about the server
 *   either way. (This runs on every foreground, and used to report "healthy" without touching
 *   the network at all — one of the ways the dot stayed green offline.)
 * - 'failed': stopped on an error with writes still queued.
 * - 'busy': another drain was already running; that one reports. */
export type DrainOutcome = 'sent' | 'idle' | 'failed' | 'busy'

/** Replays queued writes in order, one at a time. Stops (leaving the rest queued) on the first
 * failure, so a transient network blip doesn't reorder or drop later writes. A permanently
 * rejected op gets one attempt per drain; after MAX_ATTEMPTS it's parked in the dead-letter list
 * (not deleted) so it stops blocking everything behind it. Only one drain runs at a time.
 *
 * Callers must only drain with a confirmed session (see syncCoordinator.ts): without one the
 * writes go out under the anon key, and an RLS/not-null rejection of *that* would look permanent
 * and dead-letter perfectly good data. */
export async function drainQueue(): Promise<DrainOutcome> {
  if (draining) return 'busy'
  draining = true
  let answered = false
  try {
    for (;;) {
      const queue = peekAll()
      if (!queue.length) return answered ? 'sent' : 'idle'
      const op = queue[0]
      try {
        await withTimeout(applyOp(op))
        // The server has confirmed exactly this payload for its date, so only now is the date's
        // meal fingerprint recorded (never at enqueue: a dead-lettered or lost op must leave the
        // date to be re-sent). Done for this op even if a newer one for the same date replaced it
        // in the queue while it was in flight — the newer op records its own when it succeeds.
        // Written before remove(): a crash in between just re-sends an idempotent upsert.
        if (op.op === 'upsert_meal_nutrition') recordMealDaySent(op.payload)
        remove(op)
        answered = true
      } catch (err) {
        if (isPermanentError(err) && recordPermanentFailure(op, describe(err))) {
          answered = true
          continue
        }
        return 'failed'
      }
    }
  } finally {
    draining = false
  }
}

function describe(err: unknown): string {
  const { message, code } = (err ?? {}) as { message?: unknown; code?: unknown }
  return [code, message].filter((x) => typeof x === 'string' && x).join(': ') || 'unknown error'
}

export type PullResult =
  | { kind: 'ok'; remote: RemoteSnapshot; userId: string }
  /** No session, and supabase-js reported no error getting that answer — genuinely signed out. */
  | { kind: 'signed-out' }
  /** Anything thrown, including getSession() failing to refresh an expired token: transient. */
  | { kind: 'failed' }
  /** Supabase isn't configured (no .env.local): local-only mode, nothing to pull. */
  | { kind: 'unconfigured' }

/** Fetches the full remote snapshot. The caller merges it into local state (see data/merge.ts)
 * rather than overwriting, and keeps the local cache on every non-'ok' result. "Signed out" and
 * "failed" are deliberately separate results: conflating them (both used to come back as a
 * null "nothing to merge") is what kept the sync dot green with the network off. */
export async function pullRemote(): Promise<PullResult> {
  try {
    const result = await fetchAll()
    if (result === null) return { kind: 'unconfigured' }
    if (result === SIGNED_OUT) return { kind: 'signed-out' }
    return { kind: 'ok', ...result }
  } catch (err) {
    console.error('[sync] pullRemote failed', err)
    return { kind: 'failed' }
  }
}
