import { describe, expect, it } from 'vitest'
import { formatWeekForClipboard, sgn, stepWeeklyTarget, toDisplay } from '../src/lib/format'
import type { Entry } from '../src/lib/math'

const entries: Entry[] = [
  { date: '2026-08-24', lbs: 183.4 },
  { date: '2026-08-25', lbs: 183.2 },
  { date: '2026-08-26', lbs: 183.6 },
  { date: '2026-08-27', lbs: 183.0 },
  // Fri/Sat/Sun (08-28/29/30) unlogged
]

describe('formatWeekForClipboard', () => {
  it('matches the requested paste format exactly', () => {
    const text = formatWeekForClipboard({
      monday: '2026-08-24',
      weeklyLbs: 183.3,
      deltaLbs: -1.1,
      weeklyTargetLbs: -1.0,
      unit: 'lb',
      entries,
    })
    expect(text).toBe(
      [
        'WC 24/08',
        'Avg: 183.3 lbs (-1.1 on week)',
        'Target Rate: -1.0 lb/wk',
        'Mon: 183.4 | Tue: 183.2 | Wed: 183.6 | Thu: 183.0 | Fri: -- | Sat: -- | Sun: --',
      ].join('\n'),
    )
  })

  it('omits the week-over-week parenthetical for the first-ever week (no prior week to compare)', () => {
    const text = formatWeekForClipboard({
      monday: '2026-08-24',
      weeklyLbs: 183.3,
      deltaLbs: null,
      weeklyTargetLbs: -1.0,
      unit: 'lb',
      entries,
    })
    expect(text.split('\n')[1]).toBe('Avg: 183.3 lbs')
  })

  it('converts to kg for both the average and the target rate, using the singular unit for rate', () => {
    const text = formatWeekForClipboard({
      monday: '2026-08-24',
      weeklyLbs: 183.3,
      deltaLbs: -1.1,
      weeklyTargetLbs: -1.0,
      unit: 'kg',
      entries,
    })
    const lines = text.split('\n')
    expect(lines[1]).toContain('kg (')
    expect(lines[2]).toMatch(/kg\/wk$/)
  })

  it('weaves in an average-calories line and a per-day Cals line when the week has Health Connect data', () => {
    const text = formatWeekForClipboard({
      monday: '2026-08-24',
      weeklyLbs: 183.3,
      deltaLbs: -1.1,
      weeklyTargetLbs: -1.0,
      unit: 'lb',
      entries,
      nutrition: [
        { date: '2026-08-24', kcal: 2010 },
        { date: '2026-08-25', kcal: 1980 },
        { date: '2026-08-26', kcal: 2100 },
        // Thu–Sun unlogged
      ],
    })
    expect(text).toBe(
      [
        'WC 24/08',
        'Avg: 183.3 lbs (-1.1 on week)',
        'Avg calories: 2030/day',
        'Target Rate: -1.0 lb/wk',
        'Mon: 183.4 | Tue: 183.2 | Wed: 183.6 | Thu: 183.0 | Fri: -- | Sat: -- | Sun: --',
        'Cals: Mon: 2010 | Tue: 1980 | Wed: 2100 | Thu: -- | Fri: -- | Sat: -- | Sun: --',
      ].join('\n'),
    )
  })

  it('is unchanged from the weight-only format when the week has no calorie data', () => {
    const text = formatWeekForClipboard({
      monday: '2026-08-24',
      weeklyLbs: 183.3,
      deltaLbs: -1.1,
      weeklyTargetLbs: -1.0,
      unit: 'lb',
      entries,
      nutrition: [{ date: '2026-07-01', kcal: 2000 }], // different week
    })
    expect(text.split('\n')).toHaveLength(4)
    expect(text).not.toContain('Cals:')
  })

  it('uses a plain ASCII hyphen for negative signs, not the in-app minus sign', () => {
    const text = formatWeekForClipboard({
      monday: '2026-08-24',
      weeklyLbs: 183.3,
      deltaLbs: -1.1,
      weeklyTargetLbs: -1.0,
      unit: 'lb',
      entries,
    })
    expect(text).not.toContain('−') // U+2212, the design's minus sign
    expect(text).toContain('-1.1')
    expect(text).toContain('-1.0')
  })
})

describe('stepWeeklyTarget — Setup weekly-target stepper', () => {
  it('steps 0.1 lb/wk in lb', () => {
    expect(stepWeeklyTarget(-1, 'lb', 1)).toBe(-0.9)
    expect(stepWeeklyTarget(-1, 'lb', -1)).toBe(-1.1)
  })

  it('steps 0.05 kg/wk in kg (stored in lbs)', () => {
    const start = 0.5 / 0.45359237 // exactly 0.5 kg/wk
    const up = stepWeeklyTarget(start, 'kg', 1)
    expect(toDisplay(up, 'kg')).toBeCloseTo(0.55, 3)
    const down = stepWeeklyTarget(start, 'kg', -1)
    expect(toDisplay(down, 'kg')).toBeCloseTo(0.45, 3)
  })

  it('shows no float noise after many steps in either unit', () => {
    let lb = -1
    for (let i = 0; i < 7; i++) lb = stepWeeklyTarget(lb, 'lb', 1)
    expect(lb).toBe(-0.3)
    expect(sgn(toDisplay(lb, 'lb'), 2)).toBe('−0.30')

    let kg = -1
    for (let i = 0; i < 7; i++) kg = stepWeeklyTarget(kg, 'kg', 1)
    expect(sgn(toDisplay(kg, 'kg'), 2)).toBe('−0.10')
    expect(String(kg).split('.')[1]?.length ?? 0).toBeLessThanOrEqual(4)
  })

  it('keeps the ±2 lb/wk clamp', () => {
    expect(stepWeeklyTarget(2, 'lb', 1)).toBe(2)
    expect(stepWeeklyTarget(-2, 'kg', -1)).toBe(-2)
  })
})

describe('sgn — zero', () => {
  it('reads ±0.0 for anything that rounds to zero, never −0.0', () => {
    expect(sgn(0)).toBe('±0.0')
    expect(sgn(-0.04)).toBe('±0.0')
    expect(sgn(0, 2)).toBe('±0.00')
    expect(sgn(-0.05)).toBe('−0.1')
    expect(sgn(0.3)).toBe('+0.3')
  })
})
