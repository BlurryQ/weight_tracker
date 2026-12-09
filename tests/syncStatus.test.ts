import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A fake Supabase client, one level below data/api.ts, so the real requireSession / fetchAll /
// upsert code runs end to end: api -> sync -> syncCoordinator -> reducer -> deriveSyncStatus.
// `network` logs every PostgREST request; getSession calls are tracked on the mock itself.
const sb = vi.hoisted(() => {
  const s = {
    getSession: { data: { session: null as { user: { id: string } } | null }, error: null as unknown },
    rows: {} as Record<string, unknown[]>,
    settings: null as unknown,
    /** Every PostgREST request: "select entries", "upsert entries", ... */
    network: [] as string[],
    upserts: [] as { table: string; row: Record<string, unknown> }[],
    /** Simulates an unreachable server: postgrest-js returns (doesn't throw) a status-0 error. */
    unreachable: false,
  }
  const answer = <T>(ok: T) =>
    Promise.resolve(
      s.unreachable ? { data: null, error: { message: 'TypeError: Failed to fetch', code: '' }, status: 0 } : ok,
    )
  const from = (table: string) => {
    const q = {
      select: () => q,
      order: () => q,
      range: () => {
        s.network.push(`select ${table}`)
        return answer({ data: s.rows[table] ?? [], error: null, status: 200 })
      },
      maybeSingle: () => {
        s.network.push(`select ${table}`)
        return answer({ data: s.settings, error: null, status: 200 })
      },
      upsert: (row: Record<string, unknown>) => {
        s.network.push(`upsert ${table}`)
        if (!s.unreachable) s.upserts.push({ table, row })
        return answer({ error: null, status: 201 })
      },
      delete: () => ({
        eq: () => {
          s.network.push(`delete ${table}`)
          return answer({ error: null, status: 204 })
        },
      }),
    }
    return q
  }
  const getSession = vi.fn(async () => s.getSession)
  return { s, client: { auth: { getSession }, from } }
})

vi.mock('../src/data/supabaseClient', () => ({ supabaseConfigured: true, supabase: sb.client }))

import { pullRemote } from '../src/data/sync'
import { enqueue, peekAll } from '../src/data/queue'
import { authFromGetSession, createSyncCoordinator } from '../src/data/syncCoordinator'
import { reducer } from '../src/store/reducer'
import { deriveSyncStatus } from '../src/store/syncStatus'
import { initialState, type AppState } from '../src/store/types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
})

const s = sb.s
const session = (id: string) => ({ user: { id } })
const cleanups: (() => void)[] = []

/** The coordinator wired to a plain reducer loop — what AppProvider does, minus React. */
function makeApp(local: Partial<AppState> = {}) {
  let state: AppState = { ...initialState(), ...local }
  const env = { online: true }
  const coordinator = createSyncCoordinator({
    getLocal: () => state,
    hydrate: (merged) => {
      state = reducer(state, { type: 'HYDRATE', state: merged })
    },
    emit: (action) => {
      state = reducer(state, action)
    },
    isOnline: () => env.online,
  })
  cleanups.push(coordinator.watchQueue())
  return {
    coordinator,
    env,
    get state() {
      return state
    },
    status: () => deriveSyncStatus(state).kind,
    /** A write made through the app: queued, then a drain attempt (AppProvider's dispatch). */
    write: async (date: string, lbs: number) => {
      state = reducer(state, { type: 'SAVE_ENTRY', date, lbs })
      enqueue({ op: 'upsert_entry', payload: { date, lbs } })
      await coordinator.drain()
    },
  }
}

/** Puts something in the local cache, so the device has "local data" (see hasLocalData). */
const seedLocalCache = (entries: { date: string; lbs: number }[]) => store.set('wt.v1', JSON.stringify({ entries }))

beforeEach(() => {
  store.clear()
  s.getSession = { data: { session: null }, error: null }
  s.rows = {}
  s.settings = null
  s.network = []
  s.upserts = []
  s.unreachable = false
  sb.client.auth.getSession.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  vi.restoreAllMocks()
})

describe('getSession errors (expired token, refresh failed offline)', () => {
  it('is "couldn\'t tell", not signed out — and the pull reports failure, not a clean no-op', async () => {
    s.getSession = { data: { session: null }, error: new Error('Failed to fetch') }

    expect(authFromGetSession(s.getSession)).toEqual({ kind: 'unknown' })
    expect(await pullRemote()).toEqual({ kind: 'failed' })

    const app = makeApp()
    await app.coordinator.setAuth({ kind: 'unknown' })
    expect(app.state.serverContact).toBe('failed')
    expect(app.status()).toBe('offline')
    expect(deriveSyncStatus(app.state).message).toBe("Can't reach the server — showing this device's copy")
    expect(s.network).toEqual([]) // never got past getSession
  })
})

describe('genuinely signed out (no session, no error)', () => {
  it('shows signed-out and makes no pull or drain requests', async () => {
    expect(authFromGetSession(s.getSession)).toEqual({ kind: 'signed-out' })

    const app = makeApp()
    await app.coordinator.setAuth({ kind: 'signed-out' })
    await app.write('2026-08-05', 180)
    await app.coordinator.sync() // a foreground / online event
    expect(app.status()).toBe('signed-out')
    expect(deriveSyncStatus(app.state).opensSignIn).toBe(true)
    expect(sb.client.auth.getSession).not.toHaveBeenCalled()
    expect(s.network).toEqual([])
    expect(peekAll()).toHaveLength(1) // queue left alone
    expect(app.state.pendingCount).toBe(1)
  })

  it('a pull that finds no session (while auth was unknown) flips to signed-out without fetching data', async () => {
    const app = makeApp()
    await app.coordinator.setAuth({ kind: 'unknown' })
    expect(app.status()).toBe('signed-out')
    expect(sb.client.auth.getSession).toHaveBeenCalledTimes(1)
    expect(s.network).toEqual([])
  })
})

describe('pending writes', () => {
  it('an offline write is counted and keeps the dot off green', async () => {
    s.getSession = { data: { session: session('u1') }, error: null }
    const app = makeApp()
    await app.coordinator.setAuth({ kind: 'signed-in', userId: 'u1' })
    expect(app.status()).toBe('synced')

    s.network = [] // drop the boot merge's uploads (local phase log + settings)
    app.env.online = false
    await app.write('2026-08-05', 180)
    expect(app.state.pendingCount).toBe(1)
    expect(app.status()).toBe('offline')
    expect(deriveSyncStatus(app.state).message).toBe('Not synced — 1 change saved on this device')
    expect(s.network.filter((r) => r.startsWith('upsert'))).toEqual([])
  })

  it('a write while the token can\'t be refreshed (auth unknown) stays queued — never sent under the anon key', async () => {
    s.getSession = { data: { session: null }, error: new Error('Failed to fetch') }
    const app = makeApp()
    await app.coordinator.setAuth({ kind: 'unknown' })
    await app.write('2026-08-05', 180)
    expect(s.network).toEqual([])
    expect(app.state.pendingCount).toBe(1)
    expect(app.status()).toBe('offline')
  })
})

describe('checking vs synced', () => {
  it('an empty-queue drain at boot, before any successful pull, is "checking" — not synced', async () => {
    let releasePull!: () => void
    sb.client.auth.getSession.mockImplementationOnce(
      () => new Promise((resolve) => (releasePull = () => resolve({ data: { session: session('u1') }, error: null }))),
    )
    const app = makeApp()
    const booting = app.coordinator.setAuth({ kind: 'signed-in', userId: 'u1' }) // pull now in flight
    await app.coordinator.drain() // e.g. the foreground drain, queue empty
    expect(app.status()).toBe('checking')
    expect(app.state.serverContact).toBe('none')

    s.getSession = { data: { session: session('u1') }, error: null }
    releasePull()
    await booting
    expect(app.status()).toBe('synced')
  })

  it('a successful pull with an empty queue is synced', async () => {
    s.getSession = { data: { session: session('u1') }, error: null }
    s.settings = { phase: 'Cut', phase_start: '2026-08-03', weekly_target: -1, unit: 'lb', trend_window: 26, trend_window_mode: 'weeks', solve_mode: 'weight', target_lbs: 175, target_weeks: 6 }
    const app = makeApp()
    await app.coordinator.setAuth({ kind: 'signed-in', userId: 'u1' })
    expect(peekAll()).toEqual([])
    expect(app.state.serverContact).toBe('ok')
    expect(app.status()).toBe('synced')
  })

  it('a later transient failure takes it back off green', async () => {
    s.getSession = { data: { session: session('u1') }, error: null }
    const app = makeApp()
    await app.coordinator.setAuth({ kind: 'signed-in', userId: 'u1' })
    expect(app.status()).toBe('synced')
    s.unreachable = true
    await app.coordinator.sync()
    expect(app.status()).toBe('offline')
  })

  it('a drain succeeding after a failure re-runs the pull', async () => {
    s.getSession = { data: { session: session('u1') }, error: null }
    s.unreachable = true
    const app = makeApp()
    await app.coordinator.setAuth({ kind: 'signed-in', userId: 'u1' })
    expect(app.status()).toBe('offline')

    s.unreachable = false
    s.network = []
    await app.write('2026-08-05', 180)
    expect(s.network[0]).toBe('upsert entries')
    expect(s.network).toContain('select entries') // the recovery pull
    expect(app.status()).toBe('synced')
  })
})

describe('soft sign-out -> sign back in', () => {
  it('pulls, merges and drains — uploading rows that only exist on this device', async () => {
    store.set('wt.owner', 'u1')
    seedLocalCache([{ date: '2026-08-01', lbs: 181 }])
    const app = makeApp({ entries: [{ date: '2026-08-01', lbs: 181 }] }) // never made it to the server

    await app.coordinator.setAuth({ kind: 'signed-out' })
    await app.write('2026-08-05', 180) // logged while signed out
    expect(s.network).toEqual([])
    expect(app.status()).toBe('signed-out')

    s.getSession = { data: { session: session('u1') }, error: null }
    s.rows = { entries: [{ date: '2026-07-30', lbs: 182 }] }
    await app.coordinator.setAuth({ kind: 'signed-in', userId: 'u1' })

    expect(s.network).toContain('select entries')
    const uploadedDates = s.upserts.filter((u) => u.table === 'entries').map((u) => u.row.date)
    expect(uploadedDates.sort()).toEqual(['2026-08-01', '2026-08-05'])
    expect(app.state.entries.map((e) => e.date)).toEqual(['2026-07-30', '2026-08-01', '2026-08-05'])
    expect(peekAll()).toEqual([])
    expect(app.state.pendingCount).toBe(0)
    expect(app.status()).toBe('synced')
  })
})

describe('account-mismatch guard', () => {
  it('a different user signing in gets no drain, no merge, and a message', async () => {
    store.set('wt.owner', 'u1')
    seedLocalCache([{ date: '2026-08-01', lbs: 181 }])
    const app = makeApp({ entries: [{ date: '2026-08-01', lbs: 181 }] })
    enqueue({ op: 'upsert_entry', payload: { date: '2026-08-05', lbs: 180 } })

    s.getSession = { data: { session: session('u2') }, error: null }
    s.rows = { entries: [{ date: '2026-07-01', lbs: 150 }] }
    await app.coordinator.setAuth({ kind: 'signed-in', userId: 'u2' })
    await app.coordinator.drain()
    await app.coordinator.sync()

    expect(app.status()).toBe('mismatch')
    expect(app.state.toast).toMatch(/different account/i)
    expect(s.network).toEqual([])
    expect(peekAll()).toHaveLength(1)
    expect(app.state.entries).toEqual([{ date: '2026-08-01', lbs: 181 }])
    expect(store.get('wt.owner')).toBe('u1')

    // Signing back in as the owner resumes.
    s.getSession = { data: { session: session('u1') }, error: null }
    s.rows = {}
    await app.coordinator.setAuth({ kind: 'signed-in', userId: 'u1' })
    expect(s.upserts.map((u) => u.row.date)).toContain('2026-08-05')
    expect(app.status()).toBe('synced')
  })

  it("also catches it when the first sight of the user is a pull made while auth was 'unknown'", async () => {
    store.set('wt.owner', 'u1')
    seedLocalCache([{ date: '2026-08-01', lbs: 181 }])
    const app = makeApp({ entries: [{ date: '2026-08-01', lbs: 181 }] })
    s.getSession = { data: { session: session('u2') }, error: null }
    s.rows = { entries: [{ date: '2026-07-01', lbs: 150 }] }
    await app.coordinator.setAuth({ kind: 'unknown' })
    expect(app.status()).toBe('mismatch')
    expect(app.state.entries).toEqual([{ date: '2026-08-01', lbs: 181 }]) // nothing merged in
    expect(s.upserts).toEqual([])
  })

  it('a different user on a device with nothing local just becomes the owner', async () => {
    store.set('wt.owner', 'u1')
    s.getSession = { data: { session: session('u2') }, error: null }
    const app = makeApp()
    await app.coordinator.setAuth({ kind: 'signed-in', userId: 'u2' })
    expect(store.get('wt.owner')).toBe('u2')
    expect(app.status()).toBe('synced')
  })

  it('the first session ever seen on a device with data adopts it (upgrade path)', async () => {
    seedLocalCache([{ date: '2026-08-01', lbs: 181 }])
    s.getSession = { data: { session: session('u1') }, error: null }
    const app = makeApp({ entries: [{ date: '2026-08-01', lbs: 181 }] })
    await app.coordinator.setAuth({ kind: 'signed-in', userId: 'u1' })
    expect(store.get('wt.owner')).toBe('u1')
    expect(app.status()).toBe('synced')
  })
})

describe('deriveSyncStatus precedence', () => {
  const base = { syncAuth: 'signed-in', serverContact: 'ok', pendingCount: 0, deadLetterCount: 0, draining: false } as const

  it('signed-out > rejected > offline > checking > synced', () => {
    expect(deriveSyncStatus({ ...base, syncAuth: 'signed-out', deadLetterCount: 2, serverContact: 'failed' }).kind).toBe('signed-out')
    expect(deriveSyncStatus({ ...base, deadLetterCount: 2, serverContact: 'failed', pendingCount: 3 }).kind).toBe('rejected')
    expect(deriveSyncStatus({ ...base, serverContact: 'failed' }).kind).toBe('offline')
    expect(deriveSyncStatus({ ...base, serverContact: 'none', pendingCount: 1 }).kind).toBe('offline')
    expect(deriveSyncStatus({ ...base, serverContact: 'none' }).kind).toBe('checking')
    expect(deriveSyncStatus(base).kind).toBe('synced')
  })

  it('writes mid-drain are neither "not synced" nor green', () => {
    expect(deriveSyncStatus({ ...base, pendingCount: 1, draining: true }).kind).toBe('checking')
    expect(deriveSyncStatus({ ...base, pendingCount: 1, draining: true, serverContact: 'failed' }).kind).toBe('offline')
  })

  it('pluralises the pending message and keeps the rejected one', () => {
    expect(deriveSyncStatus({ ...base, pendingCount: 3 }).message).toBe('Not synced — 3 changes saved on this device')
    expect(deriveSyncStatus({ ...base, deadLetterCount: 1 }).message).toBe('1 change rejected by the server — tap to retry')
  })

  it('checking is a neutral grey, never the failure red', () => {
    expect(deriveSyncStatus({ ...base, serverContact: 'none' }).color).toBe('var(--text-dim)')
  })
})
