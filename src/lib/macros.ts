import { addDays, mondayOf } from './dates'
import type { NutritionEntry } from './energy'
import { KG_PER_LB } from './format'
import { phaseAt, type PhaseLogEntry, type PhaseName, type WeeklyAverage } from './math'
import type { Unit } from '../store/types'

/** Pure logic for the Lab's Macros page: weekly macro bars joined to the weekly weight averages,
 * protein per lb/kg, macro-calorie shares, the kcal-vs-macros data check, the protein-target
 * stepper and the suggested-by-phase ranges. No React, no I/O. MFP owns logging and targets;
 * this only analyses what Health Connect synced into `state.nutrition`. */

// --- Units -----------------------------------------------------------------

/** 2.2046… lb per kg. A g/lb figure times this is the g/kg figure. */
export const LB_PER_KG = 1 / KG_PER_LB

export const round2 = (x: number) => Math.round(x * 100) / 100
const round1 = (x: number) => Math.round(x * 10) / 10

/** A per-lb rate (g/lb) in the display unit: g/lb as-is, or g/kg. */
export function perLbToDisplay(perLb: number, unit: Unit): number {
  return unit === 'kg' ? perLb * LB_PER_KG : perLb
}

/** A per-display-unit rate (g/lb or g/kg) back to g/lb. */
export function displayToPerLb(value: number, unit: Unit): number {
  return unit === 'kg' ? value / LB_PER_KG : value
}

/** g/lb shows to 2 dp (it steps by 0.05); g/kg to 1 dp (it steps by 0.1). */
export function formatTargetRate(perLb: number, unit: Unit): string {
  const v = perLbToDisplay(perLb, unit)
  return unit === 'kg' ? v.toFixed(1) : v.toFixed(2)
}

// --- Protein target (setting) ---------------------------------------------

/** Floor and sanity ceiling, in g/lb. MUST match the check constraint in
 * supabase/migrations/0011_protein_target.sql exactly (>= 0.7 and <= 3.0): a value the database
 * rejects would stall the whole coalesced settings queue (the 0009 lesson). */
export const PROTEIN_TARGET_MIN = 0.7
export const PROTEIN_TARGET_MAX = 3.0
export const PROTEIN_TARGET_DEFAULT = 1.0

/** Every protein target that reaches state or the server goes through this. Missing, null or
 * non-numeric (an old settings row, an old cache) → the 1.0 default; otherwise rounded to the
 * column's 2 dp (numeric(4,2)) and clamped to the constraint. The DB-only 3.0 cap is applied
 * silently. */
export function normaliseProteinTarget(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : raw
  if (typeof n !== 'number' || !Number.isFinite(n)) return PROTEIN_TARGET_DEFAULT
  return Math.max(PROTEIN_TARGET_MIN, Math.min(PROTEIN_TARGET_MAX, round2(n)))
}

export const PROTEIN_TARGET_STEP: Record<Unit, number> = { lb: 0.05, kg: 0.1 }

/** One stepper press, converted at the edge like Setup's weekly-target stepper. In kg the step
 * starts from the shown 1-dp g/kg value, so a stored g/lb that came from a kg step lands back on
 * the same 0.1 g/kg grid (2-dp g/lb is far finer than half a 0.1 g/kg step, so it can't drift). */
export function stepProteinTarget(perLb: number, unit: Unit, direction: 1 | -1): number {
  const current = unit === 'kg' ? round1(perLbToDisplay(perLb, unit)) : perLb
  const next = current + direction * PROTEIN_TARGET_STEP[unit]
  return normaliseProteinTarget(displayToPerLb(next, unit))
}

export function atProteinFloor(perLb: number): boolean {
  return perLb <= PROTEIN_TARGET_MIN + 1e-9
}

// --- Window ------------------------------------------------------------------

const hasAllMacros = (n: NutritionEntry): boolean =>
  typeof n.carbsG === 'number' && typeof n.proteinG === 'number' && typeof n.fatG === 'number'

/** The ISO Mondays the Macros chart has a slot for: the same trailing `showN` weight weeks Trends
 * shows (weekly.slice(-showN)), filled in as contiguous calendar weeks, and extended forward to
 * the newest week with macros if that runs past the newest weigh-in. With no weigh-ins at all,
 * the last `showN` macro weeks (every one if showN is 0). */
export function windowMondays(weekly: WeeklyAverage[], nutrition: NutritionEntry[], showN: number): string[] {
  const macroMondays = [...new Set(nutrition.filter(hasAllMacros).map((n) => mondayOf(n.date)))].sort()
  let start: string
  let end: string
  if (weekly.length) {
    const shown = weekly.slice(-Math.max(1, showN))
    start = shown[0].monday
    end = shown[shown.length - 1].monday
  } else {
    if (!macroMondays.length) return []
    start = macroMondays[Math.max(0, macroMondays.length - (showN || macroMondays.length))]
    end = start
  }
  const lastMacro = macroMondays[macroMondays.length - 1]
  if (lastMacro && lastMacro > end) end = lastMacro

  const out: string[] = []
  for (let m = start; m <= end; m = addDays(m, 7)) out.push(m)
  return out
}

// --- Weekly aggregation ------------------------------------------------------

export interface MacroWeek {
  monday: string
  /** Days in the week with all three macros known — the days the bar averages over. 0 = no bar. */
  days: number
  /** Mean g/day over those days; null when `days` is 0. */
  proteinG: number | null
  carbsG: number | null
  fatG: number | null
  /** The week's average weight (lbs), or null if no weigh-ins that week. */
  lbs: number | null
  /** The protein target in grams for this week's own weight; null without a weight (no tick). */
  targetG: number | null
  /** Mean protein g/day over days where protein is known (needn't have carbs/fat); null if none. */
  proteinDayG: number | null
  /** proteinDayG ÷ lbs (g/lb); null without both. */
  proteinPerLb: number | null
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

/** One MacroWeek per Monday in `mondays`, joined to the weekly weight averages. */
export function weeklyMacros(
  nutrition: NutritionEntry[],
  weekly: WeeklyAverage[],
  mondays: string[],
  targetPerLb: number,
): MacroWeek[] {
  const byWeek = new Map<string, NutritionEntry[]>()
  for (const n of nutrition) {
    const key = mondayOf(n.date)
    const g = byWeek.get(key)
    if (g) g.push(n)
    else byWeek.set(key, [n])
  }
  const weights = new Map(weekly.map((w) => [w.monday, w.lbs]))

  return mondays.map((monday) => {
    const days = byWeek.get(monday) ?? []
    const full = days.filter(hasAllMacros)
    const proteinDays = days.filter((d) => typeof d.proteinG === 'number').map((d) => d.proteinG as number)
    const lbs = weights.get(monday) ?? null
    const proteinDayG = proteinDays.length ? mean(proteinDays) : null
    return {
      monday,
      days: full.length,
      proteinG: full.length ? mean(full.map((d) => d.proteinG as number)) : null,
      carbsG: full.length ? mean(full.map((d) => d.carbsG as number)) : null,
      fatG: full.length ? mean(full.map((d) => d.fatG as number)) : null,
      lbs,
      targetG: lbs == null ? null : targetPerLb * lbs,
      proteinDayG,
      proteinPerLb: lbs == null || proteinDayG == null ? null : proteinDayG / lbs,
    }
  })
}

export interface MacroShares {
  protein: number
  carbs: number
  fat: number
}

/** Share of macro calories (4 kcal/g protein and carbs, 9 kcal/g fat), in percent, summing to 100.
 * All zero when there are no macro calories at all. */
export function macroShares(proteinG: number, carbsG: number, fatG: number): MacroShares {
  const p = 4 * proteinG
  const c = 4 * carbsG
  const f = 9 * fatG
  const total = p + c + f
  if (!(total > 0)) return { protein: 0, carbs: 0, fat: 0 }
  return { protein: (100 * p) / total, carbs: (100 * c) / total, fat: (100 * f) / total }
}

/** Whole-percent shares that still add up to exactly 100 (largest remainder), for display. */
export function roundedShares(s: MacroShares): MacroShares {
  const keys = ['protein', 'carbs', 'fat'] as const
  if (s.protein + s.carbs + s.fat === 0) return { ...s }
  const floors = keys.map((k) => Math.floor(s[k]))
  let left = 100 - floors.reduce((a, b) => a + b, 0)
  const order = keys.map((k, i) => ({ i, rem: s[k] - floors[i] })).sort((a, b) => b.rem - a.rem)
  for (const o of order) {
    if (left <= 0) break
    floors[o.i] += 1
    left -= 1
  }
  return { protein: floors[0], carbs: floors[1], fat: floors[2] }
}

/** Weeks that get a bar (at least one day with all three macros). */
export const barWeeks = (weeks: MacroWeek[]) => weeks.filter((w) => w.days > 0)

/** The g-mode y-axis top: the largest weekly total rounded up to the next 250 g (min 250). */
export function gramsAxisMax(weeks: MacroWeek[]): number {
  const totals = barWeeks(weeks).map((w) => (w.proteinG ?? 0) + (w.carbsG ?? 0) + (w.fatG ?? 0))
  const top = totals.length ? Math.max(...totals) : 0
  return Math.max(250, Math.ceil(top / 250) * 250)
}

export interface WindowAverages {
  proteinG: number
  carbsG: number
  fatG: number
  shares: MacroShares
}

/** Mean of the window's bars (each week counts once), plus their macro-calorie shares. */
export function windowAverages(weeks: MacroWeek[]): WindowAverages | null {
  const bars = barWeeks(weeks)
  if (!bars.length) return null
  const proteinG = mean(bars.map((w) => w.proteinG as number))
  const carbsG = mean(bars.map((w) => w.carbsG as number))
  const fatG = mean(bars.map((w) => w.fatG as number))
  return { proteinG, carbsG, fatG, shares: macroShares(proteinG, carbsG, fatG) }
}

// --- Protein headline ---------------------------------------------------------

export interface ProteinHeadline {
  /** The newest week in the window with known protein and a weekly average weight. */
  week: MacroWeek
  perLb: number
  onTarget: boolean
  /** Mean of the window's weekly g/lb values, and how many of those weeks met the target. */
  windowAvgPerLb: number
  hit: number
  n: number
}

/** Compared at the shown 2 dp, so "1.00 g/lb" never reads "Below target" against a 1.00 target. */
const meetsTarget = (perLb: number, targetPerLb: number) => round2(perLb) >= round2(targetPerLb)

export function proteinHeadline(weeks: MacroWeek[], targetPerLb: number): ProteinHeadline | null {
  const valued = weeks.filter((w) => w.proteinPerLb != null)
  if (!valued.length) return null
  const week = valued[valued.length - 1]
  const perLb = week.proteinPerLb as number
  const values = valued.map((w) => w.proteinPerLb as number)
  return {
    week,
    perLb,
    onTarget: meetsTarget(perLb, targetPerLb),
    windowAvgPerLb: mean(values),
    hit: values.filter((v) => meetsTarget(v, targetPerLb)).length,
    n: values.length,
  }
}

// --- Phase per week ---------------------------------------------------------

/** The phase in effect for each week — straight from phaseAt().raw, so a week tag (Deload, a
 * Maintain week) is that one week only and the enclosing phase resumes either side of it, while
 * every week of a Maintain phase reads Maintain. */
export function weekPhases(mondays: string[], log: PhaseLogEntry[]): (PhaseName | null)[] {
  return mondays.map((m) => phaseAt(m, log).raw)
}

export interface PhaseRun {
  name: PhaseName | null
  start: number
  length: number
}

/** Consecutive runs of the same phase, for the label under the first bar of each run. */
export function phaseRuns(phases: (PhaseName | null)[]): PhaseRun[] {
  const runs: PhaseRun[] = []
  phases.forEach((name, i) => {
    const last = runs[runs.length - 1]
    if (last && last.name === name) last.length += 1
    else runs.push({ name, start: i, length: 1 })
  })
  return runs
}

export interface PhaseLabel {
  name: PhaseName
  /** Slot index of the run's first week. */
  start: number
  /** The full name, or just its initial (C/B/M/D) when the run is too narrow for the word. */
  text: string
}

/** The phase name under the first bar of each run. The full word when it fits inside the run,
 * otherwise the initial; and where even an initial would run into the next label (a one-week
 * Maintain right before the Cut resumes, at narrow slot widths), the longer run keeps its label.
 * Widths are estimates in px: `slotPx` per week, `insetPx` from slot edge to bar edge,
 * `charPx` per letter. */
export function phaseLabels(runs: PhaseRun[], slotPx: number, insetPx: number, charPx: number, gapPx = 3): PhaseLabel[] {
  const kept: (PhaseLabel & { x: number; end: number; length: number })[] = []
  for (const run of runs) {
    if (!run.name) continue
    const x = run.start * slotPx + insetPx
    const room = run.length * slotPx - insetPx
    const text = run.name.length * charPx <= room ? run.name : run.name[0]
    const label = { name: run.name, start: run.start, text, x, end: x + text.length * charPx, length: run.length }
    let collides = false
    while (kept.length && x < kept[kept.length - 1].end + gapPx) {
      if (kept[kept.length - 1].length < run.length) kept.pop()
      else {
        collides = true
        break
      }
    }
    if (!collides) kept.push(label)
  }
  return kept.map(({ name, start, text }) => ({ name, start, text }))
}

/** Which week slots get a "dd/mm" label: all of them up to 8 slots; beyond that every other one
 * (wider strides when even that would collide at `minGapSlots`), always the last, and never one
 * crowding the last. */
export function weekLabelIndices(count: number, minGapSlots = 2): number[] {
  if (count <= 8) return Array.from({ length: count }, (_, i) => i)
  const stride = Math.max(2, Math.ceil(minGapSlots))
  const out: number[] = []
  for (let i = 0; i < count - 1; i += stride) {
    if (count - 1 - i >= stride) out.push(i)
  }
  out.push(count - 1)
  return out
}

// --- Data check --------------------------------------------------------------

export const DATA_CHECK_THRESHOLD = 250

export interface DataCheckFlag {
  date: string
  kcal: number
  macroKcal: number
  /** |kcal − macro kcal|. */
  apart: number
}

/** Days in [from, to] (ISO, inclusive) with all three macros known whose logged kcal is more
 * than 250 away from 4C + 4P + 9F. Newest first. Unknown macros are never flagged. */
export function dataCheckFlags(nutrition: NutritionEntry[], from: string, to: string): DataCheckFlag[] {
  return nutrition
    .filter((n) => n.date >= from && n.date <= to && hasAllMacros(n))
    .map((n) => {
      const macroKcal = 4 * (n.carbsG as number) + 4 * (n.proteinG as number) + 9 * (n.fatG as number)
      return { date: n.date, kcal: n.kcal, macroKcal, apart: Math.abs(n.kcal - macroKcal) }
    })
    .filter((f) => f.apart > DATA_CHECK_THRESHOLD)
    .sort((a, b) => (a.date < b.date ? 1 : -1))
}

// --- Suggested by phase -------------------------------------------------------

export type RangeRow = 'Cut' | 'Bulk' | 'Maintain'

/** g/lb. Deload uses the Cut row. */
export const PROTEIN_RANGES: Record<RangeRow, { lo: number; hi: number }> = {
  Cut: { lo: 1.0, hi: 1.2 },
  Bulk: { lo: 0.7, hi: 1.0 },
  Maintain: { lo: 0.8, hi: 1.0 },
}

/** The app's canonical phase order (Setup's PHASES). */
const ROW_ORDER: RangeRow[] = ['Cut', 'Bulk', 'Maintain']

export function rangeRowFor(phase: PhaseName): RangeRow {
  return phase === 'Deload' ? 'Cut' : phase
}

/** Current phase's row first, then the rest in Cut → Bulk → Maintain order. */
export function suggestionOrder(phase: PhaseName): RangeRow[] {
  const current = rangeRowFor(phase)
  return [current, ...ROW_ORDER.filter((r) => r !== current)]
}

/** A range in the display unit: g/lb as-is, g/kg converted and rounded to 1 dp. */
export function rangeInUnit(row: RangeRow, unit: Unit): { lo: number; hi: number } {
  const r = PROTEIN_RANGES[row]
  return unit === 'kg' ? { lo: round1(r.lo * LB_PER_KG), hi: round1(r.hi * LB_PER_KG) } : { ...r }
}

export type RangeStatus = 'in' | 'below' | 'above'

/** Inclusive at both ends, compared at the stored 2 dp (so 1.0 is in range for Cut, 0.99 below). */
export function rangeStatus(targetPerLb: number, row: RangeRow): RangeStatus {
  const t = round2(targetPerLb)
  const { lo, hi } = PROTEIN_RANGES[row]
  if (t < lo) return 'below'
  if (t > hi) return 'above'
  return 'in'
}

/** The amber "below the current phase's range" prompt — only ever for the current phase's row,
 * and only when below (no upper cap, so above never prompts). `bottom` is the g/lb to offer. */
export function belowRangeFlag(targetPerLb: number, phase: PhaseName): { row: RangeRow; bottom: number } | null {
  const row = rangeRowFor(phase)
  return rangeStatus(targetPerLb, row) === 'below' ? { row, bottom: PROTEIN_RANGES[row].lo } : null
}

// --- Finished days only -------------------------------------------------------

/** Today's totals are still being logged in MFP, so the Macros page reads only finished days
 * (strictly before `today`). Otherwise every morning a half-logged day would drag "this week"
 * under target. */
export function finishedDays<T extends { date: string }>(nutrition: T[], today: string): T[] {
  return nutrition.filter((n) => n.date < today)
}

/** How to name the headline week relative to today: the current week is "this week so far"
 * (it is, by construction, only partly finished), the one before is "last week", older ones
 * read "WC dd/mm". */
export function headlineWeekLabel(monday: string, today: string): string {
  const thisMonday = mondayOf(today)
  if (monday === thisMonday) return 'this week so far'
  if (monday === addDays(thisMonday, -7)) return 'last week'
  return 'WC ' + monday.slice(8, 10) + '/' + monday.slice(5, 7)
}
