import type { PhaseKind, PhaseName } from '../lib/math'
import type { Macros, MealTotals } from '../lib/nutrition'
import type { SolveMode, TrendWindow, TrendWindowMode, Unit } from '../store/types'

export interface SettingsPayload {
  phase: PhaseName
  phaseStart: string
  weeklyTarget: number
  unit: Unit
  trendWindow: TrendWindow
  trendWindowMode: TrendWindowMode
  solveMode: SolveMode
  targetLbs: number
  targetWeeks: number
  /** Optional only because ops queued by older builds lack it; settingsFrom always sets it. */
  proteinTargetPerLb?: number
}

/** What callers enqueue; `ts` is stamped on write, and attempts/lastError track permanent failures. */
export type NewQueueOp =
  | { op: 'upsert_entry'; payload: { date: string; lbs: number } }
  | { op: 'delete_entry'; payload: { date: string } }
  // Macros are optional: ops queued by older builds have none, and an absent/null macro is never
  // sent (see dailyNutritionRow), so replaying one can't null out macros already in the row.
  | { op: 'upsert_nutrition'; payload: { date: string; kcal: number } & Macros }
  /** All four meal rows for one date (meal_nutrition). Write-only: never pulled back or merged. */
  | { op: 'upsert_meal_nutrition'; payload: { date: string; meals: MealTotals[] } }
  // kind is optional only because ops queued by older builds lack it; an op without it leaves the
  // stored kind alone (new rows get the column's 'week' default).
  | { op: 'upsert_phase'; payload: { start: string; name: PhaseName; kind?: PhaseKind } }
  | { op: 'upsert_settings'; payload: SettingsPayload }

export type QueueOp = NewQueueOp & { ts: number; attempts?: number; lastError?: string }

/** A queue op that permanently failed MAX_ATTEMPTS times, parked here instead of blocking the queue. */
export interface DeadLetter {
  op: QueueOp
  error: string
  ts: number
}

const QUEUE_KEY = 'wt.queue'
const DEAD_LETTER_KEY = 'wt.deadletter'
const DEAD_LETTER_CAP = 200
export const MAX_ATTEMPTS = 5

function readList<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T[]) : []
  } catch {
    return []
  }
}

/** Returns false if the write failed (e.g. storage quota), so a move between lists can avoid
 * clearing the source when the destination didn't take. */
function writeList(key: string, list: unknown[]): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(list))
    return true
  } catch {
    // Best-effort — if this throws the op is lost, but the optimistic UI update already
    // happened via the reducer, so the user's action isn't silently dropped from their view.
    return false
  }
}

const listeners = new Set<() => void>()

/** Subscribes to every change to the queue (enqueue, a synced op removed, an op dead-lettered).
 * The queue lives in localStorage, outside React, so this is how the UI's pendingCount /
 * deadLetterCount stay current without reading storage during render. Every mutation funnels
 * through write() below — recordPermanentFailure writes the dead-letter list *before* the queue —
 * so one notification per mutation, fired after both lists are settled, covers all of them.
 * Returns an unsubscribe function. */
export function onQueueChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const notify = () => {
  for (const listener of listeners) listener()
}
const read = () => readList<QueueOp>(QUEUE_KEY)
const write = (queue: QueueOp[]): boolean => {
  const ok = writeList(QUEUE_KEY, queue)
  notify()
  return ok
}

/** Same op instance across re-reads of localStorage: ts alone isn't unique (a batch enqueued in
 * one millisecond shares it), so match on the op and payload too. */
function sameOp(a: QueueOp, b: QueueOp): boolean {
  return a.ts === b.ts && a.op === b.op && JSON.stringify(a.payload) === JSON.stringify(b.payload)
}

/** The key under which a newer op of the same kind fully supersedes an older one, or null for op
 * types that are never coalesced. Settings are one whole row; a meal op carries all four meal
 * rows for its date. Entry/nutrition/phase ops are deliberately not coalesced. */
function coalesceKey(op: NewQueueOp): string | null {
  if (op.op === 'upsert_settings') return 'settings'
  if (op.op === 'upsert_meal_nutrition') return `meal:${op.payload.date}`
  return null
}

export function enqueue(op: NewQueueOp): void {
  // Settings and per-date meal writes are whole-row last-write-wins, so an older pending one is
  // dead weight — and one the server rejects would otherwise sit in front of everything queued
  // after it. (Meal dates are also re-enqueued on every resume until the server confirms them;
  // see syncMeals.) If the drain has that older op in flight, it just fails to find it afterwards
  // (see remove()), and only the op that actually succeeded records anything (see drainQueue).
  const key = coalesceKey(op)
  const queue = key ? read().filter((q) => coalesceKey(q) !== key) : read()
  queue.push({ ...op, ts: Date.now() } as QueueOp)
  write(queue)
}

export function peekAll(): QueueOp[] {
  return read()
}

/** Removes one specific queued operation (it's been synced, or dead-lettered). A no-op if it's
 * already gone, e.g. coalesced away while its request was in flight. */
export function remove(op: QueueOp): void {
  const queue = read()
  const i = queue.findIndex((q) => sameOp(q, op))
  if (i === -1) return
  queue.splice(i, 1)
  write(queue)
}

/** Records one permanent failure against `op`. On the MAX_ATTEMPTS-th it moves to the
 * dead-letter list (never deleted) and this returns true so the drain can carry on past it. */
export function recordPermanentFailure(op: QueueOp, error: string): boolean {
  const queue = read()
  const i = queue.findIndex((q) => sameOp(q, op))
  if (i === -1) return false
  const failed = { ...queue[i], attempts: (queue[i].attempts ?? 0) + 1, lastError: error }
  if (failed.attempts < MAX_ATTEMPTS) {
    queue[i] = failed
    write(queue)
    return false
  }
  queue.splice(i, 1)
  // Dead-letter first: if the queue write then fails, the op is duplicated rather than lost.
  writeList(DEAD_LETTER_KEY, [...readList<DeadLetter>(DEAD_LETTER_KEY), { op: failed, error, ts: Date.now() }].slice(-DEAD_LETTER_CAP))
  write(queue)
  return true
}

/** Moves every dead letter back into the queue for another MAX_ATTEMPTS tries (the user asked to
 * retry — see SyncDot), with attempts and lastError reset. Returns how many dead letters there
 * were.
 *
 * Order: the retried ops are merged into the current queue by their original `ts`, so a replay
 * stays chronological — a dead letter goes back ahead of anything written after it. The current
 * queue's own relative order is never changed (it's a stable merge, not a re-sort), and on a
 * `ts` tie the already-queued op goes first.
 *
 * Coalescing: for settings and per-date meal ops, only the newest op (by `ts`) per key is kept,
 * across both lists — so a stale retried op never overrides a newer queued one. An op that's
 * already queued (a duplicate left by an interrupted earlier retry) isn't added twice.
 *
 * The queue is written first and the dead-letter list cleared only if that write took: a crash
 * in between duplicates ops rather than losing them, same as recordPermanentFailure. */
export function retryDeadLetters(): number {
  const dead = readList<DeadLetter>(DEAD_LETTER_KEY)
  if (!dead.length) return 0
  const queue = read()
  const retried: QueueOp[] = dead
    .map((d) => {
      const op = { ...d.op }
      delete op.attempts
      delete op.lastError
      return op
    })
    .filter((op) => !queue.some((q) => sameOp(q, op)))
    .sort((a, b) => a.ts - b.ts) // stable: dead letters with equal ts keep their list order

  const merged: QueueOp[] = []
  let i = 0
  for (const q of queue) {
    while (i < retried.length && retried[i].ts < q.ts) merged.push(retried[i++])
    merged.push(q)
  }
  merged.push(...retried.slice(i))

  // Newest per coalesce key wins; on a ts tie the later in merged order (the queued one) does.
  const newest = new Map<string, QueueOp>()
  for (const op of merged) {
    const key = coalesceKey(op)
    if (key && (!newest.has(key) || op.ts >= newest.get(key)!.ts)) newest.set(key, op)
  }
  const next = merged.filter((op) => {
    const key = coalesceKey(op)
    return !key || newest.get(key) === op
  })

  if (!write(next)) return 0
  writeList(DEAD_LETTER_KEY, [])
  notify()
  return dead.length
}

export function deadLetterCount(): number {
  return readList<DeadLetter>(DEAD_LETTER_KEY).length
}

export function queueLength(): number {
  return read().length
}
