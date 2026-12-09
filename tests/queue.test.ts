import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/data/api', () => ({
  upsertEntry: vi.fn(),
  deleteEntry: vi.fn(),
  upsertDailyNutrition: vi.fn(),
  upsertMealNutrition: vi.fn(),
  upsertPhaseLogEntry: vi.fn(),
  upsertSettings: vi.fn(),
  fetchAll: vi.fn(),
  SIGNED_OUT: 'signed-out',
}))

import * as api from '../src/data/api'
import { deadLetterCount, enqueue, MAX_ATTEMPTS, peekAll, retryDeadLetters, type QueueOp } from '../src/data/queue'
import { drainQueue, isPermanentError } from '../src/data/sync'
import { initialState } from '../src/store/types'
import { settingsFrom } from '../src/data/merge'
import { readMealFingerprints } from '../src/data/mealFingerprints'
import { dailyNutritionRow, groupMeals, mealDaysToSend, mealFingerprint, type MealDay } from '../src/lib/nutrition'

// Vitest runs in node here, so give the modules an in-memory localStorage.
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
})

const upsertEntry = vi.mocked(api.upsertEntry)
const upsertSettings = vi.mocked(api.upsertSettings)
const constraintError = () => Object.assign(new Error('violates check constraint'), { code: '23514', status: 400 })
const entry = (date: string) => enqueue({ op: 'upsert_entry', payload: { date, lbs: 180 } })

beforeEach(() => {
  store.clear()
  vi.resetAllMocks()
})

describe('isPermanentError', () => {
  it('treats constraint violations and plain 4xx as permanent', () => {
    expect(isPermanentError({ code: '23514' })).toBe(true)
    expect(isPermanentError({ status: 400 })).toBe(true)
    expect(isPermanentError({ status: 404 })).toBe(true)
  })

  it('treats auth, timeout, rate-limit, 5xx, network and unknown errors as transient', () => {
    for (const status of [401, 403, 408, 429, 500, 503, 0]) expect(isPermanentError({ status })).toBe(false)
    expect(isPermanentError(new TypeError('Failed to fetch'))).toBe(false)
    expect(isPermanentError({ code: 'PGRST301' })).toBe(false)
    expect(isPermanentError(undefined)).toBe(false)
  })
})

describe('drainQueue', () => {
  it('a transient error never counts against the op, no matter how often it repeats', async () => {
    upsertEntry.mockRejectedValue(new TypeError('Failed to fetch'))
    entry('2026-08-05')
    let outcome
    for (let i = 0; i < MAX_ATTEMPTS * 2; i++) outcome = await drainQueue()
    expect(peekAll()).toHaveLength(1)
    expect(peekAll()[0].attempts).toBeUndefined()
    expect(deadLetterCount()).toBe(0)
    expect(outcome).toBe('failed')
  })

  it('dead-letters an op after 5 permanent failures and carries on with the next one', async () => {
    upsertEntry.mockImplementation(async (date) => {
      if (date === '2026-08-05') throw constraintError()
    })
    entry('2026-08-05')
    entry('2026-08-06')

    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      expect(await drainQueue()).toBe('failed')
      expect(peekAll()).toHaveLength(2) // still blocking, attempts counted
      expect(peekAll()[0].attempts).toBe(i)
    }
    expect(deadLetterCount()).toBe(0)

    // 5th failure: parked, and the next op proceeds in the same drain. The server answered every
    // request, so this is a real round-trip ('sent'); the dead letter itself is what keeps the
    // status off green ("rejected", see store/syncStatus.ts).
    const outcome = await drainQueue()
    expect(peekAll()).toEqual([])
    expect(upsertEntry).toHaveBeenLastCalledWith('2026-08-06', 180)
    expect(deadLetterCount()).toBe(1)
    const parked = JSON.parse(store.get('wt.deadletter')!)[0]
    expect(parked.op.payload).toEqual({ date: '2026-08-05', lbs: 180 })
    expect(parked.error).toContain('violates check constraint')
    expect(outcome).toBe('sent')
  })

  it("reports 'sent' once queued writes actually reach the server", async () => {
    upsertEntry.mockResolvedValue()
    entry('2026-08-05')
    expect(await drainQueue()).toBe('sent')
    expect(peekAll()).toEqual([])
  })

  it("an empty queue is 'idle', not a success — no network contact happened", async () => {
    expect(await drainQueue()).toBe('idle')
    expect(upsertEntry).not.toHaveBeenCalled()
  })

  it('caps the dead-letter list at 200, dropping the oldest', async () => {
    store.set('wt.deadletter', JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ op: {}, error: `old${i}`, ts: i }))))
    upsertEntry.mockRejectedValue(constraintError())
    entry('2026-08-05')
    for (let i = 0; i < MAX_ATTEMPTS; i++) await drainQueue()
    const list = JSON.parse(store.get('wt.deadletter')!)
    expect(list).toHaveLength(200)
    expect(list[0].error).toBe('old1')
    expect(list[199].op.payload.date).toBe('2026-08-05')
  })

  it('does not run concurrently with itself', async () => {
    let release!: () => void
    upsertEntry.mockImplementation(() => new Promise<void>((r) => (release = r)))
    entry('2026-08-05')
    const first = drainQueue()
    expect(await drainQueue()).toBe('busy') // returns immediately while the first is in flight
    expect(upsertEntry).toHaveBeenCalledTimes(1)
    release()
    await first
    expect(peekAll()).toEqual([])
  })
})

describe('enqueue — settings coalescing', () => {
  it('replaces an older pending settings op instead of appending', () => {
    const s = settingsFrom(initialState())
    enqueue({ op: 'upsert_settings', payload: { ...s, trendWindow: 13 } })
    entry('2026-08-05')
    enqueue({ op: 'upsert_settings', payload: { ...s, trendWindow: 52 } })
    const q = peekAll()
    expect(q.map((o) => o.op)).toEqual(['upsert_entry', 'upsert_settings'])
    expect(q[1].op === 'upsert_settings' && q[1].payload.trendWindow).toBe(52)
  })

  it('an in-flight settings op that gets coalesced away does not remove its replacement', async () => {
    const s = settingsFrom(initialState())
    let release!: () => void
    upsertSettings.mockImplementationOnce(() => new Promise<void>((r) => (release = r)))
    enqueue({ op: 'upsert_settings', payload: { ...s, trendWindow: 13 } })
    const first = drainQueue()
    enqueue({ op: 'upsert_settings', payload: { ...s, trendWindow: 52 } })
    release()
    await first
    expect(upsertSettings).toHaveBeenCalledTimes(2) // the drain loop then sent the newer one
    expect(upsertSettings).toHaveBeenLastCalledWith(expect.objectContaining({ trendWindow: 52 }))
    expect(peekAll()).toEqual([])
  })
})

describe('drainQueue — nutrition ops', () => {
  it('replays an upsert_nutrition op queued by an older build (no macros) without nulling macro columns', async () => {
    // Exactly what an older build left in localStorage.
    store.set('wt.queue', JSON.stringify([{ op: 'upsert_nutrition', payload: { date: '2026-08-05', kcal: 2100 }, ts: 1 }]))
    await drainQueue()
    const upsert = vi.mocked(api.upsertDailyNutrition)
    expect(upsert).toHaveBeenCalledTimes(1)
    const sent = upsert.mock.calls[0][0]
    expect(dailyNutritionRow(sent)).toEqual({ date: '2026-08-05', kcal: 2100 })
    expect(peekAll()).toEqual([])
  })

  it('sends macros when the op carries them', async () => {
    enqueue({ op: 'upsert_nutrition', payload: { date: '2026-08-05', kcal: 2100, carbsG: 250, proteinG: 160.5, fatG: 70 } })
    await drainQueue()
    const sent = vi.mocked(api.upsertDailyNutrition).mock.calls[0][0]
    expect(dailyNutritionRow(sent)).toEqual({ date: '2026-08-05', kcal: 2100, carbs_g: 250, protein_g: 160.5, fat_g: 70 })
  })

  it('routes upsert_meal_nutrition to one upsert per date', async () => {
    const meals = groupMeals([{ date: '2026-08-05', meal: 'lunch', kcal: 500, carbsG: 60, proteinG: 40, fatG: 15 }])[0].meals
    enqueue({ op: 'upsert_meal_nutrition', payload: { date: '2026-08-05', meals } })
    await drainQueue()
    expect(vi.mocked(api.upsertMealNutrition)).toHaveBeenCalledWith({ date: '2026-08-05', meals })
    expect(peekAll()).toEqual([])
  })
})

const mealDay = (date: string, kcal: number): MealDay =>
  groupMeals([{ date, meal: 'lunch', kcal, carbsG: 60, proteinG: 40, fatG: 15 }])[0]
const enqueueMeal = (d: MealDay) => enqueue({ op: 'upsert_meal_nutrition', payload: { date: d.date, meals: d.meals } })
const upsertMeal = () => vi.mocked(api.upsertMealNutrition)
const deadLetter = (op: QueueOp) => ({ op: { ...op, attempts: MAX_ATTEMPTS, lastError: 'x' }, error: 'x', ts: op.ts })

describe('meal fingerprints — written only once the server confirms', () => {
  it('is not written on enqueue, and is written after the op drains successfully', async () => {
    const d = mealDay('2026-08-05', 500)
    enqueueMeal(d)
    expect(readMealFingerprints()).toEqual({})
    expect(await drainQueue()).toBe('sent')
    expect(readMealFingerprints()).toEqual({ '2026-08-05': mealFingerprint(d) })
  })

  it('is not written when the op fails transiently', async () => {
    upsertMeal().mockRejectedValue(new TypeError('Failed to fetch'))
    enqueueMeal(mealDay('2026-08-05', 500))
    expect(await drainQueue()).toBe('failed')
    expect(readMealFingerprints()).toEqual({})
  })

  it('is not written when the op is dead-lettered, so the next syncMeals pass sends the date again', async () => {
    upsertMeal().mockRejectedValue(constraintError())
    const d = mealDay('2026-08-05', 500)
    const other = mealDay('2026-08-06', 600)
    store.set('wt.mealfp', JSON.stringify({ '2026-08-06': mealFingerprint(other) }))
    enqueueMeal(d)
    for (let i = 0; i < MAX_ATTEMPTS; i++) await drainQueue()
    expect(deadLetterCount()).toBe(1)
    expect(readMealFingerprints()).toEqual({ '2026-08-06': mealFingerprint(other) })
    // What syncMeals does on the next resume: the dead-lettered date is picked, the confirmed one isn't.
    expect(mealDaysToSend([d, other], readMealFingerprints(), new Set()).map((x) => x.date)).toEqual(['2026-08-05'])
  })

  it('records what the in-flight op sent even if a newer op for the date replaced it meanwhile', async () => {
    const older = mealDay('2026-08-05', 500)
    const newer = mealDay('2026-08-05', 700)
    let release!: () => void
    upsertMeal().mockImplementationOnce(() => new Promise<void>((r) => (release = r)))
    upsertMeal().mockRejectedValueOnce(new TypeError('Failed to fetch'))
    enqueueMeal(older)
    const first = drainQueue()
    enqueueMeal(newer) // coalesces the in-flight one away
    release()
    expect(await first).toBe('failed') // the newer one then failed transiently
    // The server holds `older`, so that's the fingerprint — and `newer` is still queued.
    expect(readMealFingerprints()).toEqual({ '2026-08-05': mealFingerprint(older) })
    expect(peekAll()).toHaveLength(1)
    expect(peekAll()[0].payload).toEqual({ date: '2026-08-05', meals: newer.meals })
    expect(mealDaysToSend([newer], readMealFingerprints(), new Set())).toHaveLength(1)
    await drainQueue()
    expect(readMealFingerprints()).toEqual({ '2026-08-05': mealFingerprint(newer) })
    expect(peekAll()).toEqual([])
  })
})

describe('enqueue — meal coalescing', () => {
  it('a newer meal op for the same date replaces the queued one; other dates and op types stay', () => {
    enqueueMeal(mealDay('2026-08-05', 500))
    entry('2026-08-05')
    enqueueMeal(mealDay('2026-08-06', 600))
    entry('2026-08-05')
    enqueue({ op: 'upsert_nutrition', payload: { date: '2026-08-05', kcal: 2000 } })
    enqueue({ op: 'upsert_nutrition', payload: { date: '2026-08-05', kcal: 2100 } })
    enqueueMeal(mealDay('2026-08-05', 700))
    const q = peekAll()
    expect(q.map((o) => o.op)).toEqual([
      'upsert_entry',
      'upsert_meal_nutrition',
      'upsert_entry',
      'upsert_nutrition',
      'upsert_nutrition',
      'upsert_meal_nutrition',
    ])
    expect(q[1].payload.date).toBe('2026-08-06')
    expect(q[5].payload).toEqual({ date: '2026-08-05', meals: mealDay('2026-08-05', 700).meals })
  })
})

describe('retryDeadLetters', () => {
  it('moves dead letters back with attempts reset, merged into the queue by original ts', () => {
    const op = (date: string, ts: number): QueueOp => ({ op: 'upsert_entry', payload: { date, lbs: 180 }, ts })
    store.set('wt.deadletter', JSON.stringify([deadLetter(op('a', 10)), deadLetter(op('c', 30)), deadLetter(op('e', 50))]))
    store.set('wt.queue', JSON.stringify([op('b', 20), op('d', 40)]))
    expect(retryDeadLetters()).toBe(3)
    expect(deadLetterCount()).toBe(0)
    const q = peekAll()
    expect(q.map((o) => o.payload.date)).toEqual(['a', 'b', 'c', 'd', 'e'])
    for (const o of q) {
      expect(o.attempts).toBeUndefined()
      expect(o.lastError).toBeUndefined()
    }
  })

  it('returns 0 and changes nothing when there are no dead letters', () => {
    entry('2026-08-05')
    expect(retryDeadLetters()).toBe(0)
    expect(peekAll()).toHaveLength(1)
  })

  it('a retried op gets a fresh MAX_ATTEMPTS before it is dead-lettered again', async () => {
    upsertEntry.mockRejectedValue(constraintError())
    entry('2026-08-05')
    for (let i = 0; i < MAX_ATTEMPTS; i++) await drainQueue()
    expect(deadLetterCount()).toBe(1)
    retryDeadLetters()
    expect(peekAll()[0].attempts).toBeUndefined()
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      await drainQueue()
      expect(deadLetterCount()).toBe(0)
    }
    await drainQueue()
    expect(deadLetterCount()).toBe(1)
  })

  it('a newer queued settings op wins over a retried stale one', () => {
    const s = settingsFrom(initialState())
    const stale: QueueOp = { op: 'upsert_settings', payload: { ...s, trendWindow: 13 }, ts: 10 }
    store.set('wt.deadletter', JSON.stringify([deadLetter(stale)]))
    enqueue({ op: 'upsert_settings', payload: { ...s, trendWindow: 52 } })
    retryDeadLetters()
    const q = peekAll()
    expect(q).toHaveLength(1)
    expect(q[0].op === 'upsert_settings' && q[0].payload.trendWindow).toBe(52)
    expect(deadLetterCount()).toBe(0)
  })

  it('a newer queued meal op for the same date wins over a retried stale one; other dates come back', () => {
    const staleSame = mealDay('2026-08-05', 500)
    const staleOther = mealDay('2026-08-04', 400)
    store.set(
      'wt.deadletter',
      JSON.stringify([
        deadLetter({ op: 'upsert_meal_nutrition', payload: { date: staleOther.date, meals: staleOther.meals }, ts: 5 }),
        deadLetter({ op: 'upsert_meal_nutrition', payload: { date: staleSame.date, meals: staleSame.meals }, ts: 10 }),
      ]),
    )
    const fresh = mealDay('2026-08-05', 700)
    enqueueMeal(fresh)
    retryDeadLetters()
    const q = peekAll()
    expect(q.map((o) => o.payload)).toEqual([
      { date: '2026-08-04', meals: staleOther.meals },
      { date: '2026-08-05', meals: fresh.meals },
    ])
  })

  it('does not duplicate an op already back in the queue (an earlier retry interrupted before clearing)', () => {
    const op: QueueOp = { op: 'upsert_entry', payload: { date: 'a', lbs: 180 }, ts: 10 }
    store.set('wt.deadletter', JSON.stringify([deadLetter(op)]))
    store.set('wt.queue', JSON.stringify([op]))
    retryDeadLetters()
    expect(peekAll()).toHaveLength(1)
    expect(deadLetterCount()).toBe(0)
  })
})
