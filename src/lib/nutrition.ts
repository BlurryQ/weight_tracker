import type { NutritionEntry } from './energy'

/** Pure helpers for the nutrition sync: macro-aware change detection, the daily_nutrition upsert
 * row, and the per-meal grouping/zero-fill written to meal_nutrition. No I/O here so it's all
 * unit-testable; src/data/healthConnect.ts and src/data/api.ts do the wiring. */

export const MACRO_KEYS = ['carbsG', 'proteinG', 'fatG'] as const
export type MacroKey = (typeof MACRO_KEYS)[number]
export type Macros = Partial<Record<MacroKey, number | null>>

/** Column names for the macros in both daily_nutrition and meal_nutrition. */
const MACRO_COLUMNS: Record<MacroKey, string> = { carbsG: 'carbs_g', proteinG: 'protein_g', fatG: 'fat_g' }

const known = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x)

/** Grams to the 0.1 g the columns store. */
export const round1 = (g: number) => Math.round(g * 10) / 10

/** Only the macros that are actually known. Null/undefined are dropped rather than carried as
 * null, so spreading the result never erases a value that's already there. */
export function knownMacros(m: Macros): Partial<Record<MacroKey, number>> {
  const out: Partial<Record<MacroKey, number>> = {}
  for (const k of MACRO_KEYS) {
    const v = m[k]
    if (known(v)) out[k] = v
  }
  return out
}

/** Whether a freshly read day differs from what's stored, so it needs re-sending. kcal always
 * counts; a macro counts only when the fresh read actually knows it (an unknown macro would not
 * be written, so it can't be a reason to write) — which is also what re-sends the days already
 * stored with kcal but no macros. Compared at 0.1 g so float noise isn't a change. */
export function nutritionChanged(stored: NutritionEntry | undefined, fresh: NutritionEntry): boolean {
  if (!stored || stored.kcal !== fresh.kcal) return true
  return MACRO_KEYS.some((k) => {
    const f = fresh[k]
    if (!known(f)) return false
    const s = stored[k]
    return !known(s) || round1(s) !== round1(f)
  })
}

/** The daily_nutrition upsert row. Macro columns are included only when known: PostgREST's
 * upsert updates just the columns sent, so an op queued before macros existed (or a day with no
 * macro data) leaves whatever macros the row already has untouched instead of nulling them. */
export function dailyNutritionRow(n: NutritionEntry): Record<string, string | number> {
  const row: Record<string, string | number> = { date: n.date, kcal: n.kcal }
  for (const [k, v] of Object.entries(knownMacros(n))) row[MACRO_COLUMNS[k as MacroKey]] = round1(v)
  return row
}

export const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'] as const
export type Meal = (typeof MEALS)[number]

/** One meal's totals for one day, as queued and written to meal_nutrition. */
export interface MealTotals {
  meal: Meal
  kcal: number
  carbsG: number
  proteinG: number
  fatG: number
}

export interface MealDay {
  date: string
  /** Always all four meals, in MEALS order. */
  meals: MealTotals[]
}

/** A raw per-date-per-meal sum from the native plugin (unrounded; meal names as the plugin
 * mapped them, anything unexpected folds into snack). */
export interface RawMealSum {
  date: string
  meal: string
  kcal?: number | null
  carbsG?: number | null
  proteinG?: number | null
  fatG?: number | null
}

const asMeal = (m: string): Meal => ((MEALS as readonly string[]).includes(m) ? (m as Meal) : 'snack')
const num = (x: number | null | undefined) => (known(x) ? x : 0)

/** Groups raw sums into one MealDay per date that had any record, each with ALL FOUR meals —
 * zeros for meals with no records, so a meal emptied in MFP gets zeroed rather than left stale.
 * Duplicate (date, meal) inputs are summed before rounding. Sorted by date. */
export function groupMeals(raw: RawMealSum[]): MealDay[] {
  const byDate = new Map<string, Map<Meal, [number, number, number, number]>>()
  for (const r of raw) {
    let day = byDate.get(r.date)
    if (!day) byDate.set(r.date, (day = new Map()))
    const meal = asMeal(r.meal)
    const acc = day.get(meal) ?? [0, 0, 0, 0]
    day.set(meal, [acc[0] + num(r.kcal), acc[1] + num(r.carbsG), acc[2] + num(r.proteinG), acc[3] + num(r.fatG)])
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, day]) => ({
      date,
      meals: MEALS.map((meal) => {
        const [kcal, carbs, protein, fat] = day.get(meal) ?? [0, 0, 0, 0]
        return { meal, kcal: Math.round(kcal), carbsG: round1(carbs), proteinG: round1(protein), fatG: round1(fat) }
      }),
    }))
}

/** The meal_nutrition upsert rows for one day. */
export function mealNutritionRows(day: MealDay): Record<string, string | number>[] {
  return day.meals.map((m) => ({
    date: day.date,
    meal: m.meal,
    kcal: m.kcal,
    carbs_g: m.carbsG,
    protein_g: m.proteinG,
    fat_g: m.fatG,
  }))
}

/** Compact fingerprint of a day's meals, to skip re-sending a day that hasn't changed. */
export function mealFingerprint(day: MealDay): string {
  return day.meals.map((m) => `${m.kcal},${m.carbsG},${m.proteinG},${m.fatG}`).join('|')
}

/** Which meal days need sending: those whose fingerprint differs from the last one the server
 * confirmed for this device (see data/mealFingerprints.ts) — catches food moved between meals,
 * where the daily totals don't move, and any date whose meal write never got through — plus any
 * date whose daily totals are being re-sent anyway (`alsoDates`). That half is backed by server
 * state, so it covers a fresh install, a switched account or a lost write the same way the daily
 * totals self-heal. */
export function mealDaysToSend(days: MealDay[], sentFingerprints: Record<string, string>, alsoDates: Set<string>): MealDay[] {
  return days.filter((d) => alsoDates.has(d.date) || sentFingerprints[d.date] !== mealFingerprint(d))
}
