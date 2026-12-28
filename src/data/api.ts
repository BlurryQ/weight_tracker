import type { NutritionEntry } from '../lib/energy'
import { dailyNutritionRow, mealNutritionRows, type MealDay } from '../lib/nutrition'
import type { Entry, PhaseLogEntry } from '../lib/math'
import { normaliseProteinTarget } from '../lib/macros'
import type { PostgrestError } from '@supabase/supabase-js'
import { supabase, supabaseConfigured } from './supabaseClient'
import type { SettingsPayload } from './queue'

export interface RemoteSnapshot {
  entries: Entry[]
  nutrition: NutritionEntry[]
  phaseLog: PhaseLogEntry[]
  settings: SettingsPayload | null
}

/** Returns the current session, or null when there genuinely isn't one. Throws when supabase-js
 * *couldn't tell*: with an expired access token getSession() tries a refresh, and if that refresh
 * fails (offline, project paused, 5xx) it hands back `{ session: null, error }`. Reading only
 * `session` there used to turn "can't reach the server" into "not signed in", which made the pull
 * look like a clean no-op and left the sync dot green. The throw makes it a transient failure. */
async function requireSession() {
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  return data.session
}

/** fetchAll's "there is no session" result — distinct from both a thrown error (couldn't reach
 * the server / couldn't check) and null (Supabase isn't configured at all). */
export const SIGNED_OUT = 'signed-out' as const

// Supabase/PostgREST caps an unranged select at a project-configured max-rows (commonly 1000).
// Ordered ascending with no explicit range, an oversized table would silently come back
// truncated to its *oldest* rows — the newest entries (today's weigh-in included) would just
// vanish from the app with no error. Paginating explicitly makes fetchAll correct regardless of
// table size or that project setting, rather than depending on staying under it forever.
const FETCH_PAGE_SIZE = 1000

async function fetchAllRows<T>(table: string, columns: string, orderColumn: string): Promise<T[]> {
  const rows: T[] = []
  for (let offset = 0; ; offset += FETCH_PAGE_SIZE) {
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .order(orderColumn, { ascending: true })
      .range(offset, offset + FETCH_PAGE_SIZE - 1)
    if (error) throw error
    if (!data || data.length === 0) break
    rows.push(...(data as T[]))
    if (data.length < FETCH_PAGE_SIZE) break
  }
  return rows
}

/** supabase-js returns the HTTP status beside the error, not on it; sync.ts needs it to tell a
 * permanently rejected write (4xx) from a transient one, so carry it on the thrown error. */
function fail(error: PostgrestError, status: number): never {
  throw Object.assign(error, { status })
}

export async function upsertEntry(date: string, lbs: number): Promise<void> {
  if (!supabaseConfigured) return
  const { error, status } = await supabase.from('entries').upsert({ date, lbs }, { onConflict: 'user_id,date' })
  if (error) fail(error, status)
}

export async function deleteEntry(date: string): Promise<void> {
  if (!supabaseConfigured) return
  const { error, status } = await supabase.from('entries').delete().eq('date', date)
  if (error) fail(error, status)
}

/** Upserts one day's totals. Only the macro columns that are known are sent (dailyNutritionRow),
 * so an unknown macro leaves the stored value alone rather than nulling it. */
export async function upsertDailyNutrition(n: NutritionEntry): Promise<void> {
  if (!supabaseConfigured) return
  const { error, status } = await supabase
    .from('daily_nutrition')
    .upsert(dailyNutritionRow(n), { onConflict: 'user_id,date' })
  if (error) fail(error, status)
}

/** Upserts all four meal rows for one date in a single call. */
export async function upsertMealNutrition(day: MealDay): Promise<void> {
  if (!supabaseConfigured) return
  const { error, status } = await supabase
    .from('meal_nutrition')
    .upsert(mealNutritionRows(day), { onConflict: 'user_id,date,meal' })
  if (error) fail(error, status)
}

/** `kind` is left out for an op queued by an older build, so replaying it can't change a row's kind
 * (a brand-new row then gets the column's 'week' default — which is what such a build meant). */
export async function upsertPhaseLogEntry(
  start: string,
  name: PhaseLogEntry['name'],
  kind?: PhaseLogEntry['kind'],
): Promise<void> {
  if (!supabaseConfigured) return
  const { error, status } = await supabase
    .from('phase_log')
    .upsert({ start, name, ...(kind === undefined ? {} : { kind }) }, { onConflict: 'user_id,start' })
  if (error) fail(error, status)
}

export async function upsertSettings(settings: SettingsPayload): Promise<void> {
  if (!supabaseConfigured) return
  const { error, status } = await supabase.from('settings').upsert(
    {
      phase: settings.phase,
      phase_start: settings.phaseStart,
      weekly_target: settings.weeklyTarget,
      unit: settings.unit,
      trend_window: settings.trendWindow,
      trend_window_mode: settings.trendWindowMode,
      solve_mode: settings.solveMode,
      target_lbs: settings.targetLbs,
      target_weeks: settings.targetWeeks,
      // Clamped to the 0011 check constraint so a bad value can never stall the settings queue.
      // Left out entirely for an op queued by an older build, so replaying it can't reset it.
      ...(settings.proteinTargetPerLb === undefined
        ? {}
        : { protein_target_per_lb: normaliseProteinTarget(settings.proteinTargetPerLb) }),
    },
    { onConflict: 'user_id' },
  )
  if (error) fail(error, status)
}

/** Fetches entries + phase log + settings in parallel. Returns null if Supabase isn't configured,
 * SIGNED_OUT if there's definitely no session (no network calls are made past getSession), and
 * throws on any failure — including getSession itself failing to refresh an expired token. The
 * session's user id comes back with the data so the caller can check whose rows these are before
 * merging them into this device's (see the account-mismatch guard in syncCoordinator.ts). */
export async function fetchAll(): Promise<{ userId: string; remote: RemoteSnapshot } | typeof SIGNED_OUT | null> {
  if (!supabaseConfigured) return null
  const session = await requireSession()
  if (!session) return SIGNED_OUT

  const [entryRows, nutritionRows, phaseLogRows, settingsRes] = await Promise.all([
    fetchAllRows<{ date: string; lbs: number }>('entries', 'date, lbs', 'date'),
    fetchAllRows<{ date: string; kcal: number; carbs_g: number | null; protein_g: number | null; fat_g: number | null }>(
      'daily_nutrition',
      'date, kcal, carbs_g, protein_g, fat_g',
      'date',
    ),
    fetchAllRows<{ start: string; name: PhaseLogEntry['name']; kind: PhaseLogEntry['kind'] | null }>(
      'phase_log',
      'start, name, kind',
      'start',
    ),
    supabase.from('settings').select('*').maybeSingle(),
  ])
  if (settingsRes.error) throw settingsRes.error

  const settingsRow = settingsRes.data
  const settings: SettingsPayload | null = settingsRow
    ? {
        phase: settingsRow.phase,
        phaseStart: settingsRow.phase_start,
        weeklyTarget: settingsRow.weekly_target,
        unit: settingsRow.unit,
        trendWindow: settingsRow.trend_window,
        trendWindowMode: settingsRow.trend_window_mode,
        solveMode: settingsRow.solve_mode,
        targetLbs: settingsRow.target_lbs,
        targetWeeks: settingsRow.target_weeks,
        // numeric column (may arrive as a string); absent/null (pre-0011 row) loads as 1.0.
        proteinTargetPerLb: normaliseProteinTarget(settingsRow.protein_target_per_lb),
      }
    : null

  const remote: RemoteSnapshot = {
    entries: entryRows.map((r) => ({ date: r.date, lbs: r.lbs })),
    nutrition: nutritionRows.map((r) => ({
      date: r.date,
      kcal: r.kcal,
      // numeric columns: coerce defensively in case PostgREST ever hands them back as strings.
      carbsG: r.carbs_g == null ? null : Number(r.carbs_g),
      proteinG: r.protein_g == null ? null : Number(r.protein_g),
      fatG: r.fat_g == null ? null : Number(r.fat_g),
    })),
    phaseLog: phaseLogRows.map((r) => ({ start: r.start, name: r.name, kind: r.kind === 'phase' ? 'phase' : 'week' })),
    settings,
  }
  return { userId: session.user.id, remote }
}
