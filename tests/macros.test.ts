import { describe, expect, it } from 'vitest'
import type { NutritionEntry } from '../src/lib/energy'
import {
  atProteinFloor,
  belowRangeFlag,
  dataCheckFlags,
  formatTargetRate,
  gramsAxisMax,
  macroShares,
  normaliseProteinTarget,
  perLbToDisplay,
  phaseLabels,
  phaseRuns,
  proteinHeadline,
  rangeInUnit,
  rangeStatus,
  roundedShares,
  stepProteinTarget,
  suggestionOrder,
  weekLabelIndices,
  weekPhases,
  weeklyMacros,
  windowAverages,
  windowMondays, finishedDays, headlineWeekLabel } from '../src/lib/macros'
import { weeklyAverages, type Entry, type PhaseLogEntry } from '../src/lib/math'

const day = (date: string, kcal: number, p?: number | null, c?: number | null, f?: number | null): NutritionEntry => ({
  date,
  kcal,
  proteinG: p,
  carbsG: c,
  fatG: f,
})

// WC 07/09 and WC 14/09 2026 (both Mondays).
const W1 = '2026-09-07'
const W2 = '2026-09-14'
const W3 = '2026-09-21'

describe('weeklyMacros — aggregation', () => {
  const entries: Entry[] = [
    { date: '2026-09-07', lbs: 200 },
    { date: '2026-09-08', lbs: 198 }, // W1 avg 199
    { date: '2026-09-21', lbs: 190 }, // W3 avg 190; W2 has no weigh-ins
  ]
  const weekly = weeklyAverages(entries)

  it('averages only days with all three macros known', () => {
    const nutrition = [
      day('2026-09-07', 2000, 200, 150, 60),
      day('2026-09-08', 2200, 220, 250, 80),
      day('2026-09-09', 1500, 300, null, 50), // carbs unknown → not in the bar
      day('2026-09-10', 1500, 300), // carbs/fat absent → not in the bar
    ]
    const [w] = weeklyMacros(nutrition, weekly, [W1], 1.0)
    expect(w.days).toBe(2)
    expect(w.proteinG).toBe(210)
    expect(w.carbsG).toBe(200)
    expect(w.fatG).toBe(70)
  })

  it('a week with no complete day has no bar', () => {
    const nutrition = [day('2026-09-14', 2000, 150, null, 60), day('2026-09-15', 2000)]
    const [w] = weeklyMacros(nutrition, weekly, [W2], 1.0)
    expect(w.days).toBe(0)
    expect(w.proteinG).toBeNull()
    expect(w.carbsG).toBeNull()
    expect(w.fatG).toBeNull()
    expect(gramsAxisMax([w])).toBe(250) // no bars, the axis still has a floor
  })

  it('target grams use each week’s own weight', () => {
    const nutrition = [day('2026-09-07', 2000, 200, 150, 60), day('2026-09-21', 2000, 200, 150, 60)]
    const [w1, , w3] = weeklyMacros(nutrition, weekly, [W1, W2, W3], 1.1)
    expect(w1.targetG).toBeCloseTo(1.1 * 199)
    expect(w3.targetG).toBeCloseTo(1.1 * 190)
  })

  it('a week without a weight gets no tick and no per-lb value', () => {
    const nutrition = [day('2026-09-14', 2000, 200, 150, 60)]
    const [w2] = weeklyMacros(nutrition, weekly, [W2], 1.0)
    expect(w2.days).toBe(1) // it still has a bar
    expect(w2.lbs).toBeNull()
    expect(w2.targetG).toBeNull()
    expect(w2.proteinPerLb).toBeNull()
  })

  it('per-lb protein uses every day with known protein, divided by the week’s weight', () => {
    const nutrition = [day('2026-09-07', 2000, 199, 150, 60), day('2026-09-08', 2000, 398.0)]
    const [w] = weeklyMacros(nutrition, weekly, [W1], 1.0)
    expect(w.proteinDayG).toBeCloseTo(298.5)
    expect(w.proteinPerLb).toBeCloseTo(298.5 / 199)
    expect(perLbToDisplay(w.proteinPerLb!, 'kg')).toBeCloseTo((298.5 / 199) * 2.20462, 4)
  })

  it('the g-mode axis tops out at the largest weekly total rounded up to 250', () => {
    const nutrition = [day('2026-09-07', 2000, 200, 300, 60), day('2026-09-21', 2000, 100, 100, 50)]
    expect(gramsAxisMax(weeklyMacros(nutrition, weekly, [W1, W2, W3], 1.0))).toBe(750) // 560 → 750
  })

  it('window averages count each bar once', () => {
    const nutrition = [
      day('2026-09-07', 2000, 100, 100, 100),
      day('2026-09-08', 2000, 100, 100, 100),
      day('2026-09-21', 2000, 200, 300, 50),
    ]
    const avg = windowAverages(weeklyMacros(nutrition, weekly, [W1, W2, W3], 1.0))!
    expect(avg.proteinG).toBe(150)
    expect(avg.carbsG).toBe(200)
    expect(avg.fatG).toBe(75)
  })
})

describe('proteinHeadline', () => {
  const weekly = weeklyAverages([
    { date: '2026-09-07', lbs: 200 },
    { date: '2026-09-14', lbs: 200 },
  ])

  it('"this week" is the newest week with protein AND a weight; counts weeks on target', () => {
    const nutrition = [
      day('2026-09-07', 2000, 220, 150, 60), // 1.10 g/lb
      day('2026-09-14', 2000, 180, 150, 60), // 0.90 g/lb
      day('2026-09-21', 2000, 300, 150, 60), // no weight → skipped
    ]
    const h = proteinHeadline(weeklyMacros(nutrition, weekly, [W1, W2, W3], 1.0), 1.0)!
    expect(h.week.monday).toBe(W2)
    expect(h.perLb).toBeCloseTo(0.9)
    expect(h.onTarget).toBe(false)
    expect(h.windowAvgPerLb).toBeCloseTo(1.0)
    expect(h.hit).toBe(1)
    expect(h.n).toBe(2)
  })

  it('is on target when the value equals the target', () => {
    const h = proteinHeadline(weeklyMacros([day('2026-09-14', 2000, 200, 1, 1)], weekly, [W2], 1.0), 1.0)!
    expect(h.onTarget).toBe(true)
  })

  it('is null with nothing to show', () => {
    expect(proteinHeadline(weeklyMacros([], weekly, [W1], 1.0), 1.0)).toBeNull()
  })
})

describe('macroShares', () => {
  it('uses 4/4/9 kcal per gram', () => {
    const s = macroShares(100, 100, 100) // 400 + 400 + 900 = 1700
    expect(s.protein).toBeCloseTo((400 / 1700) * 100)
    expect(s.carbs).toBeCloseTo((400 / 1700) * 100)
    expect(s.fat).toBeCloseTo((900 / 1700) * 100)
  })

  it('sums to 100', () => {
    for (const [p, c, f] of [
      [180, 250, 70],
      [1, 2, 3],
      [210.3, 199.9, 81.7],
    ]) {
      const s = macroShares(p, c, f)
      expect(s.protein + s.carbs + s.fat).toBeCloseTo(100, 10)
      const r = roundedShares(s)
      expect(r.protein + r.carbs + r.fat).toBe(100)
    }
  })

  it('is all zero with no macro calories', () => {
    expect(macroShares(0, 0, 0)).toEqual({ protein: 0, carbs: 0, fat: 0 })
  })
})

describe('dataCheckFlags', () => {
  it('flags strictly more than 250 kcal apart', () => {
    // macros say 4·100 + 4·100 + 9·100 = 1700
    const nutrition = [
      day('2026-09-01', 1950, 100, 100, 100), // 250 apart → not flagged
      day('2026-09-02', 1951, 100, 100, 100), // 251 → flagged
      day('2026-09-03', 1449, 100, 100, 100), // 251 the other way → flagged
      day('2026-09-04', 1450, 100, 100, 100), // 250 → not flagged
    ]
    const flags = dataCheckFlags(nutrition, '2026-09-01', '2026-09-30')
    expect(flags.map((f) => f.date)).toEqual(['2026-09-03', '2026-09-02'])
    expect(flags[1]).toEqual({ date: '2026-09-02', kcal: 1951, macroKcal: 1700, apart: 251 })
  })

  it('never flags a day with an unknown macro', () => {
    const nutrition = [day('2026-09-02', 5000, 100, null, 100), day('2026-09-03', 5000, 100, 100), day('2026-09-04', 5000)]
    expect(dataCheckFlags(nutrition, '2026-09-01', '2026-09-30')).toEqual([])
  })

  it('only counts days inside the window, newest first', () => {
    const nutrition = [
      day('2026-08-31', 3000, 100, 100, 100), // before
      day('2026-09-05', 3000, 100, 100, 100),
      day('2026-09-20', 3000, 100, 100, 100),
      day('2026-09-10', 3000, 100, 100, 100),
      day('2026-10-01', 3000, 100, 100, 100), // after
    ]
    expect(dataCheckFlags(nutrition, '2026-09-01', '2026-09-30').map((f) => f.date)).toEqual([
      '2026-09-20',
      '2026-09-10',
      '2026-09-05',
    ])
  })
})

describe('windowMondays', () => {
  const weekly = weeklyAverages([
    { date: '2026-08-31', lbs: 200 },
    { date: '2026-09-07', lbs: 199 },
    { date: '2026-09-21', lbs: 197 }, // W2 skipped
  ])

  it('takes the trailing showN weight weeks and fills calendar gaps', () => {
    expect(windowMondays(weekly, [], 2)).toEqual([W1, W2, W3])
    expect(windowMondays(weekly, [], 99)).toEqual(['2026-08-31', W1, W2, W3])
  })

  it('extends forward to the newest week with macros', () => {
    expect(windowMondays(weekly, [day('2026-09-29', 2000, 1, 1, 1)], 1)).toEqual([W3, '2026-09-28'])
    // a day without full macros doesn't extend it
    expect(windowMondays(weekly, [day('2026-09-29', 2000, 1)], 1)).toEqual([W3])
  })

  it('falls back to macro weeks with no weigh-ins at all', () => {
    const nutrition = [day('2026-09-08', 2000, 1, 1, 1), day('2026-09-22', 2000, 1, 1, 1)]
    expect(windowMondays([], nutrition, 0)).toEqual([W1, W2, W3])
    expect(windowMondays([], [], 8)).toEqual([])
  })
})

describe('phase per week (via phaseAt)', () => {
  // The user's real shape: a Cut from 24 Aug with single Maintain weeks folded inside it.
  const log: PhaseLogEntry[] = [
    { start: '2026-08-24', name: 'Cut' },
    { start: '2026-09-21', name: 'Maintain' },
    { start: '2026-11-09', name: 'Maintain' },
    { start: '2026-11-16', name: 'Maintain' },
  ]

  it('a single Maintain week inside a Cut is Maintain that week only, Cut either side', () => {
    expect(weekPhases(['2026-09-14', '2026-09-21', '2026-09-28', '2026-10-05'], log)).toEqual([
      'Cut',
      'Maintain',
      'Cut',
      'Cut',
    ])
    expect(weekPhases(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'], log)).toEqual([
      'Cut',
      'Maintain',
      'Maintain',
      'Cut',
    ])
  })

  it('a Deload week shows as Deload; weeks before any phase are null', () => {
    const withDeload: PhaseLogEntry[] = [...log, { start: '2026-10-12', name: 'Deload' }]
    expect(weekPhases(['2026-08-17', '2026-10-12', '2026-10-19'], withDeload)).toEqual([null, 'Deload', 'Cut'])
  })

  it('every week of a Maintain phase reads Maintain, and it runs as one label', () => {
    const withPhase: PhaseLogEntry[] = [
      { start: '2026-08-24', name: 'Cut', kind: 'week' }, // migrated row: still the Cut phase
      { start: '2026-11-30', name: 'Maintain', kind: 'phase' },
      { start: '2026-12-14', name: 'Deload', kind: 'week' },
    ]
    const phases = weekPhases(['2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21'], withPhase)
    expect(phases).toEqual(['Cut', 'Maintain', 'Maintain', 'Deload', 'Maintain'])
    expect(phaseRuns(phases).map((r) => [r.name, r.length])).toEqual([
      ['Cut', 1],
      ['Maintain', 2],
      ['Deload', 1],
      ['Maintain', 1],
    ])
  })

  it('groups runs of identical phases for the labels', () => {
    expect(phaseRuns(['Cut', 'Cut', 'Maintain', 'Cut', null, null])).toEqual([
      { name: 'Cut', start: 0, length: 2 },
      { name: 'Maintain', start: 2, length: 1 },
      { name: 'Cut', start: 3, length: 1 },
      { name: null, start: 4, length: 2 },
    ])
  })
})

describe('phaseLabels', () => {
  const runs = phaseRuns(['Cut', 'Cut', 'Cut', 'Cut', 'Maintain', 'Cut', 'Cut', 'Cut', 'Cut'])

  it('uses the full word where it fits and the initial where it does not', () => {
    // 40 px slots: CUT (18.6 px) fits in its run; MAINTAIN (49.6 px) doesn't fit one slot
    expect(phaseLabels(runs, 40, 0, 6.2)).toEqual([
      { name: 'Cut', start: 0, text: 'Cut' },
      { name: 'Maintain', start: 4, text: 'M' },
      { name: 'Cut', start: 5, text: 'Cut' },
    ])
  })

  it('drops the shorter run’s label when two would collide', () => {
    // 5 px slots: the one-week M would run straight into the next CUT, which is the longer run
    expect(phaseLabels(runs, 5, 0, 6.2).map((l) => `${l.start}:${l.text}`)).toEqual(['0:Cut', '5:Cut'])
  })

  it('skips weeks with no phase', () => {
    expect(phaseLabels(phaseRuns([null, null, 'Bulk']), 40, 0, 6.2)).toEqual([{ name: 'Bulk', start: 2, text: 'Bulk' }])
  })
})

describe('weekLabelIndices', () => {
  it('labels every week up to 8', () => {
    expect(weekLabelIndices(8)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })

  it('labels every other week beyond 8, plus the last', () => {
    expect(weekLabelIndices(13)).toEqual([0, 2, 4, 6, 8, 10, 12])
    expect(weekLabelIndices(10)).toEqual([0, 2, 4, 6, 9]) // 8 would crowd the last
  })

  it('widens the stride when labels would collide', () => {
    expect(weekLabelIndices(26, 4.2)).toEqual([0, 5, 10, 15, 20, 25])
  })
})

describe('suggestions by phase', () => {
  it('orders the current phase first, then Cut → Bulk → Maintain', () => {
    expect(suggestionOrder('Cut')).toEqual(['Cut', 'Bulk', 'Maintain'])
    expect(suggestionOrder('Bulk')).toEqual(['Bulk', 'Cut', 'Maintain'])
    expect(suggestionOrder('Maintain')).toEqual(['Maintain', 'Cut', 'Bulk'])
    expect(suggestionOrder('Deload')).toEqual(['Cut', 'Bulk', 'Maintain'])
  })

  it('in / below / above, inclusive at the boundaries', () => {
    expect(rangeStatus(1.0, 'Cut')).toBe('in')
    expect(rangeStatus(0.99, 'Cut')).toBe('below')
    expect(rangeStatus(1.2, 'Cut')).toBe('in')
    expect(rangeStatus(1.21, 'Cut')).toBe('above')
    expect(rangeStatus(0.7, 'Bulk')).toBe('in')
    expect(rangeStatus(1.0, 'Bulk')).toBe('in')
    expect(rangeStatus(1.05, 'Bulk')).toBe('above')
    expect(rangeStatus(0.8, 'Maintain')).toBe('in')
    expect(rangeStatus(0.75, 'Maintain')).toBe('below')
    // float noise from a kg round-trip doesn't knock a boundary value out
    expect(rangeStatus(0.1 + 0.9, 'Cut')).toBe('in')
  })

  it('converts ranges to g/kg at 1 dp', () => {
    expect(rangeInUnit('Cut', 'kg')).toEqual({ lo: 2.2, hi: 2.6 })
    expect(rangeInUnit('Bulk', 'kg')).toEqual({ lo: 1.5, hi: 2.2 })
    expect(rangeInUnit('Maintain', 'kg')).toEqual({ lo: 1.8, hi: 2.2 })
    expect(rangeInUnit('Maintain', 'lb')).toEqual({ lo: 0.8, hi: 1.0 })
  })

  it('flags only when below the current phase’s range', () => {
    expect(belowRangeFlag(0.9, 'Cut')).toEqual({ row: 'Cut', bottom: 1.0 })
    expect(belowRangeFlag(0.9, 'Deload')).toEqual({ row: 'Cut', bottom: 1.0 })
    expect(belowRangeFlag(1.0, 'Cut')).toBeNull()
    expect(belowRangeFlag(1.5, 'Cut')).toBeNull() // above: no flag
    // below another phase's range, but in the current one's → no flag
    expect(belowRangeFlag(0.75, 'Bulk')).toBeNull()
    expect(belowRangeFlag(0.75, 'Maintain')).toEqual({ row: 'Maintain', bottom: 0.8 })
  })
})

describe('protein target', () => {
  it('defaults to 1.0 when missing or unreadable', () => {
    expect(normaliseProteinTarget(undefined)).toBe(1.0)
    expect(normaliseProteinTarget(null)).toBe(1.0)
    expect(normaliseProteinTarget('nope')).toBe(1.0)
    expect(normaliseProteinTarget('1.25')).toBe(1.25)
  })

  it('clamps at the 0.70 floor (and silently at the 3.0 DB cap)', () => {
    expect(normaliseProteinTarget(0.69)).toBe(0.7)
    expect(normaliseProteinTarget(3.01)).toBe(3.0)
    expect(stepProteinTarget(0.7, 'lb', -1)).toBe(0.7)
    expect(stepProteinTarget(0.7, 'kg', -1)).toBe(0.7)
    expect(atProteinFloor(0.7)).toBe(true)
    expect(atProteinFloor(0.75)).toBe(false)
  })

  it('steps 0.05 g/lb in lb', () => {
    expect(stepProteinTarget(1.0, 'lb', 1)).toBe(1.05)
    expect(stepProteinTarget(1.0, 'lb', -1)).toBe(0.95)
    let t = 1.0
    for (let i = 0; i < 7; i++) t = stepProteinTarget(t, 'lb', -1)
    expect(t).toBe(0.7) // 0.65 clamps
  })

  it('steps 0.1 g/kg in kg and round-trips without drift', () => {
    let t = 1.0 // 2.2 g/kg
    const shown: string[] = [formatTargetRate(t, 'kg')]
    for (let i = 0; i < 20; i++) {
      t = stepProteinTarget(t, 'kg', 1)
      shown.push(formatTargetRate(t, 'kg'))
    }
    expect(shown).toEqual(Array.from({ length: 21 }, (_, i) => (2.2 + i * 0.1).toFixed(1)))
    for (let i = 0; i < 20; i++) t = stepProteinTarget(t, 'kg', -1)
    expect(formatTargetRate(t, 'kg')).toBe('2.2')
    // what's stored fits numeric(4,2)
    expect(Math.round(t * 100) / 100).toBe(t)
  })

  it('kg stepping down stops at the floor and comes back up onto the 0.1 grid', () => {
    let t = stepProteinTarget(0.73, 'kg', -1) // 1.6 → 1.5 g/kg = 0.68 g/lb → floor
    expect(t).toBe(0.7)
    t = stepProteinTarget(t, 'kg', 1)
    expect(formatTargetRate(t, 'kg')).toBe('1.6')
  })
})

describe('finished days only (today is still being logged)', () => {
  it('drops today and anything after it, keeps earlier days', () => {
    const rows = [{ date: '2026-12-13' }, { date: '2026-12-14' }, { date: '2026-12-15' }]
    expect(finishedDays(rows, '2026-12-14').map((r) => r.date)).toEqual(['2026-12-13'])
  })
})

describe('headline week label', () => {
  // 2026-12-14 is a Monday.
  it('names the current week "this week so far"', () => {
    expect(headlineWeekLabel('2026-12-14', '2026-12-17')).toBe('this week so far')
  })
  it('names the previous week "last week", even on the Monday', () => {
    expect(headlineWeekLabel('2026-12-07', '2026-12-14')).toBe('last week')
  })
  it('names older weeks by their Monday', () => {
    expect(headlineWeekLabel('2026-11-30', '2026-12-14')).toBe('WC 30/11')
  })
})
