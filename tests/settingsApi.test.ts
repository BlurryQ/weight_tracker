import { beforeEach, describe, expect, it, vi } from 'vitest'

// A minimal fake Supabase client so the real upsertSettings / fetchAll mapping runs.
const sb = vi.hoisted(() => {
  const s = { settings: null as unknown, upserts: [] as { table: string; row: Record<string, unknown> }[] }
  const from = (table: string) => {
    const q = {
      select: () => q,
      order: () => q,
      range: () => Promise.resolve({ data: [], error: null, status: 200 }),
      maybeSingle: () => Promise.resolve({ data: s.settings, error: null, status: 200 }),
      upsert: (row: Record<string, unknown>) => {
        s.upserts.push({ table, row })
        return Promise.resolve({ error: null, status: 201 })
      },
    }
    return q
  }
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } }, error: null }) },
    from,
  }
  return { s, client }
})

vi.mock('../src/data/supabaseClient', () => ({ supabaseConfigured: true, supabase: sb.client }))

import { fetchAll, upsertSettings } from '../src/data/api'
import { settingsFrom } from '../src/data/merge'
import { initialState } from '../src/store/types'

const row = {
  phase: 'Cut',
  phase_start: '2026-08-24',
  weekly_target: -1,
  unit: 'lb',
  trend_window: 26,
  trend_window_mode: 'weeks',
  solve_mode: 'weight',
  target_lbs: 175,
  target_weeks: 6,
}

async function loadedTarget(): Promise<number | undefined> {
  const res = await fetchAll()
  if (!res || typeof res === 'string') throw new Error('expected a snapshot')
  return res.remote.settings?.proteinTargetPerLb
}

beforeEach(() => {
  sb.s.settings = null
  sb.s.upserts = []
})

describe('settings — protein_target_per_lb', () => {
  it('the settings upsert includes protein_target_per_lb', async () => {
    await upsertSettings({ ...settingsFrom(initialState()), proteinTargetPerLb: 1.15 })
    expect(sb.s.upserts[0].table).toBe('settings')
    expect(sb.s.upserts[0].row.protein_target_per_lb).toBe(1.15)
  })

  it('clamps what it sends to the 0011 check constraint (>= 0.7, <= 3.0)', async () => {
    await upsertSettings({ ...settingsFrom(initialState()), proteinTargetPerLb: 0.6 })
    await upsertSettings({ ...settingsFrom(initialState()), proteinTargetPerLb: 9 })
    expect(sb.s.upserts.map((u) => u.row.protein_target_per_lb)).toEqual([0.7, 3.0])
  })

  it('leaves the column out for an op queued by an older build', async () => {
    const { proteinTargetPerLb: _drop, ...old } = settingsFrom(initialState())
    void _drop
    await upsertSettings(old)
    expect('protein_target_per_lb' in sb.s.upserts[0].row).toBe(false)
  })

  it('loads a row without the column (pre-0011) or with null as 1.0', async () => {
    sb.s.settings = { ...row }
    expect(await loadedTarget()).toBe(1.0)
    sb.s.settings = { ...row, protein_target_per_lb: null }
    expect(await loadedTarget()).toBe(1.0)
  })

  it('loads a numeric column that arrives as a string', async () => {
    sb.s.settings = { ...row, protein_target_per_lb: '1.25' }
    expect(await loadedTarget()).toBe(1.25)
  })
})
