import { DAY_MS, addDays, diffDays, mondayOf, parseDate } from './dates'

export interface Entry {
  date: string
  lbs: number
}

export interface WeeklyAverage {
  monday: string
  lbs: number
  n: number
}

export type PhaseName = 'Cut' | 'Bulk' | 'Maintain' | 'Deload'
/** A span's direction: the standing phases. Deload is never one — it is only ever a week tag. */
export type Direction = 'Cut' | 'Bulk' | 'Maintain'
/** 'phase' = the start of a standing phase (Setup's phase grid); 'week' = a one-week tag
 * (Setup's "Log … week" pills). */
export type PhaseKind = 'phase' | 'week'

export interface PhaseLogEntry {
  start: string
  name: PhaseName
  /** Missing on old local snapshots and old queue ops; missing reads as 'week'. */
  kind?: PhaseKind
}

export interface PhaseSpan {
  dir: Direction
  start: string
}

/** Whether a phase-log row starts (or continues) a standing phase. Cut/Bulk always do, whatever
 * their kind: rows from before the kind column existed all migrated as 'week', and Cut/Bulk can
 * only ever be phases. Maintain does only when it was logged as a phase; Deload never does. */
export function isPhaseStart(p: Pick<PhaseLogEntry, 'name' | 'kind'>): boolean {
  return p.name === 'Cut' || p.name === 'Bulk' || (p.name === 'Maintain' && p.kind === 'phase')
}

/** The sync payload for a phase-log row: kind always explicit ('week' when it was missing). */
export function phasePayload(p: PhaseLogEntry): Required<PhaseLogEntry> {
  return { start: p.start, name: p.name, kind: p.kind ?? 'week' }
}

/** Phase-log rows in `next` that aren't in `prev` as-is (new, or changed name/kind) — the rows a
 * phase action needs upserted. A single action can touch two (a week tag plus the phase start it
 * pushed to next Monday). */
export function changedPhaseRows(prev: PhaseLogEntry[], next: PhaseLogEntry[]): PhaseLogEntry[] {
  const before = new Map(prev.map((p) => [p.start, p]))
  return next.filter((p) => {
    const b = before.get(p.start)
    return !b || b.name !== p.name || (b.kind ?? 'week') !== (p.kind ?? 'week')
  })
}

/** A one-week tag (Deload, or a Maintain week): labels its own week, never creates or breaks a span. */
export function isWeekTag(p: Pick<PhaseLogEntry, 'name' | 'kind'>): boolean {
  return !isPhaseStart(p)
}

export interface FitResult {
  intercept: number
  slope: number
  r2: number
}

/** Mean of entries within the last `days` calendar days ending `days-1-offsetDays` ago,
 * dividing by the number of entries actually found, not by `days` — missing days are simply absent. */
export function avg(entries: Entry[], days: number, today: string, offsetDays = 0): number | null {
  const hi = parseDate(today).getTime() - offsetDays * DAY_MS
  const lo = hi - (days - 1) * DAY_MS
  const values = entries
    .filter((e) => {
      const t = parseDate(e.date).getTime()
      return t >= lo && t <= hi
    })
    .map((e) => e.lbs)
  if (!values.length) return null
  return values.reduce((a, b) => a + b, 0) / values.length
}

/** Groups entries by ISO Monday and means each group. Weeks with no entries are simply omitted. */
export function weeklyAverages(entries: Entry[]): WeeklyAverage[] {
  const groups = new Map<string, number[]>()
  for (const e of entries) {
    const key = mondayOf(e.date)
    const g = groups.get(key)
    if (g) g.push(e.lbs)
    else groups.set(key, [e.lbs])
  }
  return [...groups.entries()]
    .map(([monday, values]) => ({
      monday,
      lbs: values.reduce((a, b) => a + b, 0) / values.length,
      n: values.length,
    }))
    .sort((a, b) => (a.monday < b.monday ? -1 : 1))
}

/** The span direction a phase-log row starts, or null for a week tag (which folds into the
 * enclosing span). */
export function dirOf(p: Pick<PhaseLogEntry, 'name' | 'kind'>): Direction | null {
  return isPhaseStart(p) ? (p.name as Direction) : null
}

/** Deduped by ISO week (last entry wins per week), sorted ascending by start date.
 * Mandatory to run on both load and write: an unconditionally-appended phase log grows without
 * bound and stacks duplicate band edges at one x on the chart. */
export function dedupePhaseLog(log: PhaseLogEntry[]): PhaseLogEntry[] {
  const seen = new Map<string, PhaseLogEntry>()
  for (const p of log || []) {
    if (p?.start) seen.set(mondayOf(p.start), p)
  }
  return [...seen.values()].sort((a, b) => (a.start < b.start ? -1 : 1))
}

/** Standing-phase spans (Cut/Bulk/Maintain), derived from a (deduped) phase log. Week tags fold
 * into whatever phase they sit inside, and consecutive phase starts of the same direction merge
 * into one span. */
export function phaseSpans(log: PhaseLogEntry[]): PhaseSpan[] {
  const out: PhaseSpan[] = []
  for (const p of dedupePhaseLog(log)) {
    const dir = dirOf(p)
    if (!dir) continue
    if (out.length && out[out.length - 1].dir === dir) continue
    out.push({ dir, start: mondayOf(p.start) })
  }
  return out
}

/** ISO Mondays holding a week tag — these don't create their own chart band (they fold into the
 * enclosing span), but are still worth marking on the chart so a "this week should look level,
 * not trending" week is visible at a glance. */
export function foldedWeeks(log: PhaseLogEntry[]): string[] {
  return dedupePhaseLog(log)
    .filter(isWeekTag)
    .map((p) => mondayOf(p.start))
}

export interface PhaseAt {
  /** Direction of the enclosing span (used for the History phase tag and sign colours). */
  dir: Direction | null
  /** The phase name in effect: the week tag's name on a tagged week, else the span direction
   * (used for the History detail line, e.g. "Deload · 7 of 7 days", and the Lab's phase strip). */
  raw: PhaseName | null
  /** The week tag logged for exactly this week, if any. */
  weekTag: PhaseName | null
}

/** Which phase was in effect for a given ISO Monday: the enclosing span's direction, and the raw
 * name (so History can show "Deload" while the chart band still reads "Cut").
 *
 * Week tags are one-week events, not standing states — a Deload logged for one Monday must not
 * keep labeling every week after it until the next log entry. Only the exact week it was logged
 * for shows its name; every other week reads the span direction, same as the chart band
 * underneath it — so every week of a Maintain phase reads Maintain. */
export function phaseAt(monday: string, log: PhaseLogEntry[]): PhaseAt {
  const spans = phaseSpans(log)
  const span = spans.filter((p) => p.start <= monday).slice(-1)[0]
  const dir = span ? span.dir : null

  const exact = dedupePhaseLog(log).find((p) => mondayOf(p.start) === monday)
  const weekTag = exact && isWeekTag(exact) ? exact.name : null
  return { dir, raw: weekTag ?? dir, weekTag }
}

/** The direction the phase-aware sign rule should use: the current phase if it's a standing one
 * (Cut/Bulk/Maintain), otherwise (a legacy Deload phase) the direction of the enclosing span,
 * defaulting to Cut if there's no span history at all. */
export function currentDir(phase: PhaseName, log: PhaseLogEntry[]): Direction {
  if (phase !== 'Deload') return phase
  const spans = phaseSpans(log)
  return spans.length ? spans[spans.length - 1].dir : 'Cut'
}

/** The week counter (1-based) for a phase started `phaseStart`. Clamped to week 1: a week tag
 * logged in a phase's first week moves that phase's start to the following Monday, so for the
 * rest of the tagged week phaseStart sits in the future. */
export function phaseWeekNumber(phaseStart: string, today: string): number {
  return Math.max(1, Math.floor(diffDays(mondayOf(phaseStart), today) / 7) + 1)
}

export type SignColor = 'lime' | 'red' | 'grey'

/** How far from flat (lbs/wk, either way) still counts as holding weight during a Maintain phase.
 * Shared by signColor and the pace ring/label. */
export const MAINTAIN_TOLERANCE_LBS = 0.2

/** Cut/Bulk: |v| < 0.05 -> grey; otherwise lime if the value is "good" for the direction
 * (positive for Bulk, negative for Cut), red if not. Maintain: lime within ±0.2 lb/wk of flat,
 * red beyond it either way. `value` is in lbs (per week, for Maintain's tolerance to mean much). */
export function signColor(value: number, dir: Direction): SignColor {
  if (dir === 'Maintain') return Math.abs(value) <= MAINTAIN_TOLERANCE_LBS + 1e-9 ? 'lime' : 'red'
  if (Math.abs(value) < 0.05) return 'grey'
  const good = dir === 'Bulk' ? value > 0 : value < 0
  return good ? 'lime' : 'red'
}

/** Ordinary least-squares fit over {x, y} points. x is typically a week index, y a weekly average. */
export function leastSquaresFit(points: { x: number; y: number }[]): FitResult {
  const n = points.length
  if (n < 2) return { intercept: n ? points[0].y : 0, slope: 0, r2: 0 }
  const mx = points.reduce((s, p) => s + p.x, 0) / n
  const my = points.reduce((s, p) => s + p.y, 0) / n
  let num = 0
  let den = 0
  for (const p of points) {
    num += (p.x - mx) * (p.y - my)
    den += (p.x - mx) ** 2
  }
  const slope = den === 0 ? 0 : num / den
  const intercept = my - slope * mx
  let ssRes = 0
  let ssTot = 0
  for (const p of points) {
    const pred = intercept + slope * p.x
    ssRes += (p.y - pred) ** 2
    ssTot += (p.y - my) ** 2
  }
  const r2 = ssTot === 0 ? 1 : 1 - ssRes / ssTot
  return { intercept, slope, r2 }
}

/** The 4-week (or fewer) least-squares slope used to drive rate/wk, the pace ring, and the
 * Reach solver — the rate is always computed over the most recent `weeks` weekly averages. */
export function fitSlope(weekly: WeeklyAverage[], weeks: number): FitResult {
  const window = weekly.slice(-weeks)
  return leastSquaresFit(window.map((w, i) => ({ x: i, y: w.lbs })))
}

// --- Reach solver -----------------------------------------------------

const FLAT_THRESHOLD = 0.03

export interface ReachContext {
  /** Most recent weekly average (lbs) — the solver anchors here, not the 7-day average
   * and not the regression's fitted value. */
  current: number
  /** lbs/week, from the 4-week fit. */
  slopeLbs: number
  /** The Monday of the most recent weekly average — projections count forward from here. */
  lastMonday: string
}

export type ReachByWeightResult =
  | { kind: 'atTarget' }
  | { kind: 'flat' }
  | { kind: 'unreachable'; slopeLbs: number }
  | { kind: 'reachable'; weeks: number; date: string; roundedWeeks: number }

export type ReachByDateResult =
  | { kind: 'flat'; weight: number; date: string }
  | { kind: 'projected'; weight: number; date: string }

// Rounds the total day count (weeks * 7), not weeks first then * 7 — the two diverge for
// fractional weeks (e.g. 19.87 weeks -> 139 days -> 10 Jan, vs a naive round(weeks)*7 -> 140
// days -> 11 Jan). This is a real prototype behavior, not what the README's formula literally
// says; verified against the "10 Jan 2027" Reach card output in screens/01-today.png.
function dateAtWeeks(lastMonday: string, weeks: number): string {
  return addDays(lastMonday, Math.round(weeks * 7))
}

/** Within this many lbs of the target weight you're already there — typical during a Maintain
 * phase with the target set to the weight being held. Without it a target a hair away read as
 * "Not on this trend … moving away" (weeks under 0.2) or a far-off date on a near-flat slope. */
export const AT_TARGET_LBS = 0.25

export function solveByWeight(ctx: ReachContext, targetLbs: number): ReachByWeightResult {
  if (Math.abs(targetLbs - ctx.current) < AT_TARGET_LBS) return { kind: 'atTarget' }
  const flat = Math.abs(ctx.slopeLbs) < FLAT_THRESHOLD
  if (flat) return { kind: 'flat' }
  const weeks = (targetLbs - ctx.current) / ctx.slopeLbs
  const reachable = weeks > 0.2 && weeks <= 260
  if (!reachable) return { kind: 'unreachable', slopeLbs: ctx.slopeLbs }
  return {
    kind: 'reachable',
    weeks,
    roundedWeeks: Math.round(weeks),
    date: dateAtWeeks(ctx.lastMonday, weeks),
  }
}

export function solveByDate(ctx: ReachContext, targetWeeks: number): ReachByDateResult {
  const flat = Math.abs(ctx.slopeLbs) < FLAT_THRESHOLD
  const weight = ctx.current + ctx.slopeLbs * targetWeeks
  const date = dateAtWeeks(ctx.lastMonday, targetWeeks)
  return flat ? { kind: 'flat', weight, date } : { kind: 'projected', weight, date }
}

/** The projection horizon (weeks) the Today chart should draw, coupled to the solver:
 * clamped 1-52 when reachable, falling back to 6 when flat/unreachable. In 'date' solve mode
 * the chart instead follows the user-chosen targetWeeks directly. */
export function projectionWeeks(
  solveMode: 'weight' | 'date',
  targetWeeks: number,
  weightResult: ReachByWeightResult,
): number {
  if (solveMode === 'date') return targetWeeks
  if (weightResult.kind !== 'reachable') return 6
  return Math.min(52, Math.max(1, weightResult.roundedWeeks))
}

export function daysBetween(a: string, b: string): number {
  return diffDays(a, b)
}

// --- Pace ring -----------------------------------------------------

export interface PaceStatus {
  onPace: boolean
  /** Percent of weekly target achieved, clamped 0-150 (can exceed 100 when running ahead). */
  pct: number
}

/** Whether the 4-week rate is keeping pace with the signed weekly target, and by how much.
 * A near-zero weeklyTarget (Maintain — same <0.05 threshold as paceLabel) is "on pace" when the
 * rate is within ±MAINTAIN_TOLERANCE_LBS (0.2 lbs/wk) of flat, same as signColor's Maintain rule; otherwise on-pace means the rate has reached at least
 * 75% of the signed target. */
export function paceStatus(slopeLbs: number, weeklyTarget: number): PaceStatus {
  if (Math.abs(weeklyTarget) < 0.05) {
    const onPace = Math.abs(slopeLbs) <= MAINTAIN_TOLERANCE_LBS + 1e-9
    return { onPace, pct: onPace ? 100 : 60 }
  }
  const onPace = weeklyTarget < 0 ? slopeLbs <= weeklyTarget * 0.75 : slopeLbs >= weeklyTarget * 0.75
  const pct = Math.max(0, Math.min(150, Math.round((slopeLbs / weeklyTarget) * 100)))
  return { onPace, pct }
}

// --- Data quality (Trends) -----------------------------------------

export interface CompletionRatio {
  logged: number
  possible: number
  pct: number
  label: string
}

/** How many of the possible days in a Trends window actually have a logged entry — a trust
 * signal for the trend numbers next to it (a slope fit on 60% of days is noisier than one on
 * 95%). The window is clamped to not start before the first-ever entry, so "ALL" doesn't count
 * days before tracking began as "missed". */
export function completionRatio(entries: Entry[], windowWeeks: number, today: string): CompletionRatio {
  const windowStart = addDays(today, -(windowWeeks * 7 - 1))
  const firstEntryDate = entries.reduce((min, e) => (e.date < min ? e.date : min), today)
  const lo = firstEntryDate > windowStart ? firstEntryDate : windowStart
  const possible = diffDays(lo, today) + 1
  const logged = entries.filter((e) => e.date >= lo && e.date <= today).length
  const pct = possible > 0 ? Math.round((logged / possible) * 100) : 0
  return { logged, possible, pct, label: completionLabel(pct) }
}

export function completionLabel(pct: number): string {
  if (pct >= 90) return 'Very accurate'
  if (pct >= 70) return 'Reliable'
  if (pct >= 50) return 'A bit sparse'
  return 'Too sparse to trust'
}

/** Plain-English read on how tightly a fit's R² actually sits on the line — the raw number
 * alone doesn't say whether 0.7 is "fine" or "concerning". */
export function fitQualityLabel(r2: number): string {
  if (r2 >= 0.9) return 'Tight fit'
  if (r2 >= 0.7) return 'Decent fit'
  if (r2 >= 0.4) return 'Noisy'
  return 'Very noisy'
}

/** Consecutive days logged counting back from today. If today isn't logged yet (e.g. you
 * haven't weighed in this morning), counts back from yesterday instead — the streak isn't
 * broken until a day actually passes without an entry. */
export function currentStreak(entries: Entry[], today: string): number {
  const logged = new Set(entries.map((e) => e.date))
  let d = logged.has(today) ? today : addDays(today, -1)
  let streak = 0
  while (logged.has(d)) {
    streak++
    d = addDays(d, -1)
  }
  return streak
}

/** The longest run of consecutive logged days across the whole history, not just the current
 * streak — a "personal best" to put the current streak in context. */
export function longestStreak(entries: Entry[]): number {
  const dates = [...new Set(entries.map((e) => e.date))].sort()
  let best = 0
  let run = 0
  let prev: string | null = null
  for (const d of dates) {
    run = prev && diffDays(prev, d) === 1 ? run + 1 : 1
    best = Math.max(best, run)
    prev = d
  }
  return best
}

export interface LastWeekStat {
  monday: string
  lbs: number
  /** vs the week before this one, or null if there's no earlier completed week to compare to. */
  deltaLbs: number | null
}

/** The most recent *complete* ISO week's average — the current week in progress (if it already
 * has entries) is excluded, so this never presents a partial week as if it were final. Today's
 * Last Week stat uses this; the delta follows the same "compare to whatever completed week came
 * before it" convention History already uses (a gap week with no entries is silently skipped,
 * not treated as a zero). */
export function lastCompletedWeek(weekly: WeeklyAverage[], today: string): LastWeekStat | null {
  const currentMonday = mondayOf(today)
  const completed = weekly.filter((w) => w.monday < currentMonday)
  if (!completed.length) return null
  const last = completed[completed.length - 1]
  const prev = completed[completed.length - 2]
  return { monday: last.monday, lbs: last.lbs, deltaLbs: prev ? last.lbs - prev.lbs : null }
}

// --- History phase grouping -----------------------------------------

export interface WeekGroup {
  /** null for weeks logged before any phase history exists — an unlabeled leading group. */
  span: PhaseSpan | null
  weeks: WeeklyAverage[]
}

/** Buckets ascending weekly averages into their `phaseSpans()` span (Cut/Bulk/Maintain — same
 * folding rule as the chart bands: a week tag stays inside whichever span it falls in, it does
 * not get its own group). Each week keeps its own identity inside
 * the group — callers must still call `phaseAt()` per week for tags/colors, grouping is purely
 * presentational. */
export function groupWeeksBySpan(weekly: WeeklyAverage[], log: PhaseLogEntry[]): WeekGroup[] {
  const spans = phaseSpans(log)
  const groups: WeekGroup[] = []
  for (const week of weekly) {
    const span = spans.filter((s) => s.start <= week.monday).slice(-1)[0] ?? null
    const lastGroup = groups[groups.length - 1]
    const sameGroup = lastGroup && lastGroup.span?.start === span?.start && lastGroup.span?.dir === span?.dir
    if (sameGroup) {
      lastGroup.weeks.push(week)
    } else {
      groups.push({ span, weeks: [week] })
    }
  }
  return groups
}

// --- Trends phase-anchored window ------------------------------------

export type TrendWindowMode = 'weeks' | 'phaseStart' | 'lastDeload' | 'lastMaintain'

export type PhaseAnchorMode = Exclude<TrendWindowMode, 'weeks'>

/** Whether a `lastDeload`/`lastMaintain` anchor actually has a logged week to anchor to — the
 * Trends anchor picker hides an anchor entirely (rather than showing a dead toggle) when this
 * is false. */
export function hasFoldedWeek(log: PhaseLogEntry[], name: 'Deload' | 'Maintain'): boolean {
  return dedupePhaseLog(log).some((p) => p.name === name && isWeekTag(p))
}

/** How many trailing weekly points to show when the window is anchored to a phase event instead
 * of a fixed week count. Anchor = the current span's start (`phaseStart`, Maintain spans
 * included), the most recent Deload week tag (`lastDeload`), or the most recent Maintain week tag
 * (`lastMaintain` — never a Maintain phase start) — any of
 * the latter two fall back to the phase-start anchor when none has been logged yet, avoiding an
 * undefined window rather than a genuinely different anchor. Floored at 3 weeks (the chart
 * already needs >=2 points to render at all) and capped at however much history actually
 * exists. */
export function phaseAnchoredShowN(weekly: WeeklyAverage[], log: PhaseLogEntry[], mode: PhaseAnchorMode): number {
  if (!weekly.length) return 0
  const spans = phaseSpans(log)
  const phaseStartAnchor = spans.length ? spans[spans.length - 1].start : weekly[0].monday

  let anchor = phaseStartAnchor
  if (mode !== 'phaseStart') {
    const foldedName = mode === 'lastDeload' ? 'Deload' : 'Maintain'
    const folded = dedupePhaseLog(log)
      .filter((p) => p.name === foldedName && isWeekTag(p))
      .map((p) => mondayOf(p.start))
    if (folded.length) anchor = folded[folded.length - 1]
  }

  const lastMonday = weekly[weekly.length - 1].monday
  const weeksSince = Math.floor(diffDays(mondayOf(anchor), lastMonday) / 7) + 1
  return Math.max(3, Math.min(weekly.length, weeksSince))
}

export interface PhaseTotal {
  changeLbs: number
  avgRateLbs: number
}

/** Total weight change over a phase-span's shown weeks (last weekly average minus first — same
 * basis as the Trends "Change" card) and the average weekly rate implied by it. Fewer than 2
 * weeks has no rate to give. */
export function phaseTotal(weeks: WeeklyAverage[]): PhaseTotal {
  if (weeks.length < 2) return { changeLbs: 0, avgRateLbs: 0 }
  const changeLbs = weeks[weeks.length - 1].lbs - weeks[0].lbs
  return { changeLbs, avgRateLbs: changeLbs / (weeks.length - 1) }
}

/** A short phrase describing how the 4-week rate compares to the weekly target, for the Today
 * rate bar. The verb ("losing"/"gaining") follows the sign of the rate itself, not the phase
 * name, so it reads correctly under both a Cut and a Bulk target. A near-zero target (a genuine
 * Maintain phase, not a folded week) has no magnitude to compare against, so it only reports
 * flat/gaining/losing. */
export function paceLabel(slopeLbs: number, weeklyTarget: number): string {
  if (Math.abs(weeklyTarget) < 0.05) {
    if (Math.abs(slopeLbs) <= MAINTAIN_TOLERANCE_LBS + 1e-9) return 'on target'
    return slopeLbs > 0 ? 'gaining' : 'losing'
  }
  const verb = slopeLbs > 0 ? 'gaining' : slopeLbs < 0 ? 'losing' : 'flat'
  if (Math.sign(slopeLbs) !== Math.sign(weeklyTarget)) return `under target, ${verb}`
  const ratio = slopeLbs / weeklyTarget
  if (ratio > 1.15) return 'over target'
  if (ratio < 0.85) return `under target, still ${verb}`
  return 'on target'
}
