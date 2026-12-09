import { mealFingerprint, type MealDay } from '../lib/nutrition'

/** Per-date fingerprints of the meal rows the server has CONFIRMED for this device, so an
 * unchanged day isn't re-sent on every resume. Written only when an upsert_meal_nutrition op
 * succeeds in the drain (see drainQueue) — never at enqueue time, so a meal write that was
 * dead-lettered, or lost along with the queue, leaves no fingerprint and the next Health Connect
 * pass sends the date again. Pruned to the lookback window by syncMeals; meal data itself is
 * never stored. */
const MEAL_FP_KEY = 'wt.mealfp'

export function readMealFingerprints(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(MEAL_FP_KEY) ?? '{}') as Record<string, string>
  } catch {
    return {}
  }
}

function writeMealFingerprints(fps: Record<string, string>): void {
  try {
    localStorage.setItem(MEAL_FP_KEY, JSON.stringify(fps))
  } catch {
    // Worst case the days get re-sent next time — idempotent upserts.
  }
}

/** Records that the server accepted exactly `sent` (the op's payload) for its date. */
export function recordMealDaySent(sent: MealDay): void {
  writeMealFingerprints({ ...readMealFingerprints(), [sent.date]: mealFingerprint(sent) })
}

/** Drops fingerprints for dates before `from` (outside the lookback window). */
export function pruneMealFingerprints(from: string): void {
  const prev = readMealFingerprints()
  const next: Record<string, string> = {}
  for (const [date, fp] of Object.entries(prev)) if (date >= from) next[date] = fp
  if (Object.keys(next).length !== Object.keys(prev).length) writeMealFingerprints(next)
}
