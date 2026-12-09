import { describe, expect, it } from 'vitest'
import {
  dailyNutritionRow,
  groupMeals,
  mealDaysToSend,
  mealFingerprint,
  mealNutritionRows,
  nutritionChanged,
} from '../src/lib/nutrition'

describe('nutritionChanged', () => {
  const stored = { date: '2026-12-01', kcal: 2000, carbsG: 200, proteinG: 150, fatG: 60 }

  it('is true for a day not stored yet, or a different kcal', () => {
    expect(nutritionChanged(undefined, { date: '2026-12-01', kcal: 2000 })).toBe(true)
    expect(nutritionChanged(stored, { ...stored, kcal: 2001 })).toBe(true)
  })

  it('is false when kcal and every macro match', () => {
    expect(nutritionChanged(stored, { ...stored })).toBe(false)
  })

  it('is true when a macro differs, even with identical kcal', () => {
    expect(nutritionChanged(stored, { ...stored, proteinG: 150.1 })).toBe(true)
  })

  it('re-sends a day stored with kcal but no macros once macros are known', () => {
    expect(nutritionChanged({ date: '2026-12-01', kcal: 2000 }, stored)).toBe(true)
    expect(nutritionChanged({ date: '2026-12-01', kcal: 2000, carbsG: null, proteinG: null, fatG: null }, stored)).toBe(true)
  })

  it('does not count an unknown fresh macro as a change (it would not be written anyway)', () => {
    expect(nutritionChanged(stored, { date: '2026-12-01', kcal: 2000, carbsG: null })).toBe(false)
    expect(nutritionChanged({ date: '2026-12-01', kcal: 2000 }, { date: '2026-12-01', kcal: 2000 })).toBe(false)
  })

  it('ignores float noise below 0.1 g', () => {
    expect(nutritionChanged(stored, { ...stored, carbsG: 200.0000001 })).toBe(false)
  })
})

describe('dailyNutritionRow', () => {
  it('an old queued payload without macros sends no macro columns (so nothing gets nulled)', () => {
    const row = dailyNutritionRow({ date: '2026-12-01', kcal: 2000 })
    expect(row).toEqual({ date: '2026-12-01', kcal: 2000 })
    expect(Object.keys(row)).not.toContain('carbs_g')
  })

  it('omits null macros and maps known ones to their columns at 0.1 g', () => {
    expect(dailyNutritionRow({ date: '2026-12-01', kcal: 2000, carbsG: 210.04, proteinG: null, fatG: 0 })).toEqual({
      date: '2026-12-01',
      kcal: 2000,
      carbs_g: 210,
      fat_g: 0,
    })
  })
})

describe('groupMeals', () => {
  it('zero-fills all four meals for each date that had any record, sorted by date', () => {
    const days = groupMeals([
      { date: '2026-12-02', meal: 'dinner', kcal: 800.4, carbsG: 90.04, proteinG: 50, fatG: 20 },
      { date: '2026-12-01', meal: 'breakfast', kcal: 400, carbsG: 50, proteinG: 30, fatG: 10 },
    ])
    expect(days.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02'])
    expect(days[1].meals).toEqual([
      { meal: 'breakfast', kcal: 0, carbsG: 0, proteinG: 0, fatG: 0 },
      { meal: 'lunch', kcal: 0, carbsG: 0, proteinG: 0, fatG: 0 },
      { meal: 'dinner', kcal: 800, carbsG: 90, proteinG: 50, fatG: 20 },
      { meal: 'snack', kcal: 0, carbsG: 0, proteinG: 0, fatG: 0 },
    ])
  })

  it('sums duplicates before rounding, folds unknown meal names into snack, treats missing nutrients as 0', () => {
    const [day] = groupMeals([
      { date: '2026-12-01', meal: 'snack', kcal: 100.4, carbsG: 10.04, proteinG: null, fatG: 1 },
      { date: '2026-12-01', meal: 'mystery', kcal: 100.4, carbsG: 10.04, fatG: 1 },
    ])
    expect(day.meals.find((m) => m.meal === 'snack')).toEqual({ meal: 'snack', kcal: 201, carbsG: 20.1, proteinG: 0, fatG: 2 })
  })

  it('emits no days for no records', () => {
    expect(groupMeals([])).toEqual([])
  })

  it('builds one row per meal for the upsert', () => {
    const [day] = groupMeals([{ date: '2026-12-01', meal: 'lunch', kcal: 500, carbsG: 60, proteinG: 40, fatG: 15 }])
    const rows = mealNutritionRows(day)
    expect(rows).toHaveLength(4)
    expect(rows[1]).toEqual({ date: '2026-12-01', meal: 'lunch', kcal: 500, carbs_g: 60, protein_g: 40, fat_g: 15 })
    expect(rows[0]).toEqual({ date: '2026-12-01', meal: 'breakfast', kcal: 0, carbs_g: 0, protein_g: 0, fat_g: 0 })
  })
})

describe('mealDaysToSend', () => {
  const days = groupMeals([
    { date: '2026-12-01', meal: 'lunch', kcal: 500, carbsG: 60, proteinG: 40, fatG: 15 },
    { date: '2026-12-02', meal: 'lunch', kcal: 600, carbsG: 60, proteinG: 40, fatG: 15 },
  ])

  it('sends days never sent, skips unchanged ones', () => {
    expect(mealDaysToSend(days, {}, new Set()).map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02'])
    const fps = { '2026-12-01': mealFingerprint(days[0]), '2026-12-02': mealFingerprint(days[1]) }
    expect(mealDaysToSend(days, fps, new Set())).toEqual([])
  })

  it('sends a day whose food moved between meals even though the totals did not change', () => {
    const before = groupMeals([{ date: '2026-12-01', meal: 'lunch', kcal: 500, carbsG: 60, proteinG: 40, fatG: 15 }])[0]
    const after = groupMeals([{ date: '2026-12-01', meal: 'dinner', kcal: 500, carbsG: 60, proteinG: 40, fatG: 15 }])
    expect(mealDaysToSend(after, { '2026-12-01': mealFingerprint(before) }, new Set())).toHaveLength(1)
  })

  it('also sends a day whose daily totals are being re-sent, fingerprint or not', () => {
    const fps = { '2026-12-01': mealFingerprint(days[0]), '2026-12-02': mealFingerprint(days[1]) }
    expect(mealDaysToSend(days, fps, new Set(['2026-12-02'])).map((d) => d.date)).toEqual(['2026-12-02'])
  })
})
