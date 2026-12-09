import { Capacitor, registerPlugin } from '@capacitor/core'
import { addDays, today } from '../lib/dates'
import type { NutritionEntry } from '../lib/energy'
import {
  groupMeals,
  knownMacros,
  mealDaysToSend,
  mealFingerprint,
  nutritionChanged,
  round1,
  type MealDay,
  type RawMealSum,
} from '../lib/nutrition'
import type { Action } from '../store/reducer'
import { enqueue } from './queue'

/** Days of history re-read from Health Connect on each app open. Health Connect only retains
 * ~30 days on-device; older days come from the one-time historical backfill in Supabase. */
const LOOKBACK_DAYS = 35

/** Bridge to the local Kotlin plugin (android/app/src/main/java/.../HealthConnectPlugin.kt).
 * On web/iOS the proxy exists but every call rejects — callers gate on healthConnectSupported()
 * first, so those rejections are never hit in practice. */
interface HealthConnectNative {
  isAvailable(): Promise<{ available: boolean }>
  hasPermission(): Promise<{ granted: boolean }>
  requestPermission(): Promise<{ granted: boolean }>
  readDailyCalories(opts: { startDate: string; endDate: string }): Promise<{
    days: { date: string; kcal: number; carbsG?: number | null; proteinG?: number | null; fatG?: number | null }[]
  }>
  /** Raw MyFitnessPal sums per (local date, meal); only meals that had records. */
  readMealNutrition(opts: { startDate: string; endDate: string }): Promise<{ meals: RawMealSum[] }>
  /** Debug builds only — up to 50 raw records, for checking what MFP writes. Not called by the
   * app; run it from devtools: `Capacitor.Plugins.HealthConnect.dumpNutritionSample({...})`. */
  dumpNutritionSample(opts: { startDate: string; endDate: string }): Promise<{ records: unknown[] }>
}

const HealthConnect = registerPlugin<HealthConnectNative>('HealthConnect')

/** Health Connect is Android-only. On web/PWA/iOS every function here is an inert no-op and the
 * calories feature simply shows "not connected". */
export function healthConnectSupported(): boolean {
  return Capacitor.getPlatform() === 'android'
}

export async function isCalorieAccessGranted(): Promise<boolean> {
  if (!healthConnectSupported()) return false
  try {
    if (!(await HealthConnect.isAvailable()).available) return false
    return (await HealthConnect.hasPermission()).granted
  } catch {
    return false
  }
}

export async function requestCalorieAccess(): Promise<boolean> {
  if (!healthConnectSupported()) return false
  try {
    if (!(await HealthConnect.isAvailable()).available) return false
    return (await HealthConnect.requestPermission()).granted
  } catch {
    return false
  }
}

async function readDailyCaloriesFromDevice(fromIso: string, toIso: string): Promise<NutritionEntry[]> {
  const { days } = await HealthConnect.readDailyCalories({ startDate: fromIso, endDate: toIso })
  return days
    .map((d) => {
      // The plugin already rounds to 0.1 g; re-rounding just guards the change check against float noise.
      const macros = Object.fromEntries(Object.entries(knownMacros(d)).map(([k, v]) => [k, round1(v)]))
      return { date: d.date, kcal: Math.round(d.kcal), ...macros }
    })
    .filter((d) => d.kcal > 0)
}

/** Per-date fingerprints of the meal rows this device last enqueued, so an unchanged day isn't
 * re-sent on every resume. Pruned to the lookback window; meal data itself is never stored. */
const MEAL_FP_KEY = 'wt.mealfp'

function readMealFingerprints(): Record<string, string> {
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

/** Reads MFP's per-meal breakdown and enqueues every date whose meals changed (or whose daily
 * totals are being re-sent). Each enqueued date carries all four meals, zero-filled. */
async function syncMeals(from: string, to: string, dailyChanged: Set<string>): Promise<void> {
  let days: MealDay[]
  try {
    days = groupMeals((await HealthConnect.readMealNutrition({ startDate: from, endDate: to })).meals)
  } catch {
    return
  }
  const prev = readMealFingerprints()
  const send = mealDaysToSend(days, prev, dailyChanged)
  if (!send.length) return
  for (const d of send) enqueue({ op: 'upsert_meal_nutrition', payload: { date: d.date, meals: d.meals } })
  const next: Record<string, string> = {}
  for (const [date, fp] of Object.entries(prev)) if (date >= from) next[date] = fp
  for (const d of send) next[d.date] = mealFingerprint(d)
  writeMealFingerprints(next)
}

/** Reads recent daily calorie + macro totals from Health Connect and dispatches only the days
 * that differ from what's already in the store (macros included, so days stored before macros
 * were read get re-sent once) — keeps the offline write queue small on a resume where nothing
 * changed. Then enqueues the per-meal breakdown for the same window (see syncMeals). No-op off
 * Android or before access is granted. Never looks further back than LOOKBACK_DAYS: older
 * daily_nutrition rows (some hand-corrected) are left alone. */
export async function syncHealthConnect(
  current: NutritionEntry[],
  dispatch: (action: Action) => void,
): Promise<void> {
  if (!healthConnectSupported()) return
  if (!(await isCalorieAccessGranted())) return

  const to = today()
  const from = addDays(to, -(LOOKBACK_DAYS - 1))

  let fresh: NutritionEntry[]
  try {
    fresh = await readDailyCaloriesFromDevice(from, to)
  } catch {
    return // Health Connect unavailable / permission revoked mid-session — try again next resume.
  }

  const byDate = new Map(current.map((n) => [n.date, n]))
  const changed = fresh.filter((n) => nutritionChanged(byDate.get(n.date), n))
  if (changed.length) dispatch({ type: 'MERGE_NUTRITION', entries: changed })

  await syncMeals(from, to, new Set(changed.map((n) => n.date)))
}
