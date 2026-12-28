import { describe, expect, it } from 'vitest'
import { reducer } from '../src/store/reducer'
import { initialState } from '../src/store/types'
import { changedPhaseRows } from '../src/lib/math'
import { addDays, diffDays, mondayOf, today } from '../src/lib/dates'

describe('reducer — SET_PHASE', () => {
  it('is a no-op when tapping the already-selected phase (does not reset the week counter)', () => {
    const state = { ...initialState(), phase: 'Cut' as const, phaseStart: '2026-08-03' }
    const next = reducer(state, { type: 'SET_PHASE', phase: 'Cut' })
    expect(next).toBe(state) // same reference — nothing changed
  })

  it('resets phaseStart to today and logs the change when the phase actually changes', () => {
    const state = { ...initialState(), phase: 'Cut' as const, phaseStart: '2026-08-03' }
    const next = reducer(state, { type: 'SET_PHASE', phase: 'Bulk' })
    expect(next.phase).toBe('Bulk')
    expect(next.phaseStart).toBe(today())
    expect(next.phaseLog[next.phaseLog.length - 1]).toEqual({ start: today(), name: 'Bulk', kind: 'phase' })
  })
})

describe('reducer — STAGE_PHASE / COMMIT_PHASE_CHANGE / UNDO_PHASE_CHANGE (the staged commit)', () => {
  it('STAGE_PHASE sets pendingPhase only — phase/phaseStart/phaseLog are untouched', () => {
    const state = { ...initialState(), phase: 'Cut' as const, phaseStart: '2026-08-03' }
    const next = reducer(state, { type: 'STAGE_PHASE', phase: 'Bulk' })
    expect(next.pendingPhase).toBe('Bulk')
    expect(next.phase).toBe('Cut')
    expect(next.phaseStart).toBe('2026-08-03')
    expect(next.phaseLog).toBe(state.phaseLog)
  })

  it('STAGE_PHASE on the already-current phase is a no-op when nothing is pending', () => {
    const state = { ...initialState(), phase: 'Cut' as const, pendingPhase: null }
    const next = reducer(state, { type: 'STAGE_PHASE', phase: 'Cut' })
    expect(next).toBe(state)
  })

  it('STAGE_PHASE on the already-current phase clears a stray pending selection', () => {
    const state = { ...initialState(), phase: 'Cut' as const, pendingPhase: 'Bulk' as const }
    const next = reducer(state, { type: 'STAGE_PHASE', phase: 'Cut' })
    expect(next.pendingPhase).toBeNull()
  })

  it('STAGE_PHASE on the already-staged phase again cancels the staging', () => {
    const state = { ...initialState(), phase: 'Cut' as const, pendingPhase: 'Bulk' as const }
    const next = reducer(state, { type: 'STAGE_PHASE', phase: 'Bulk' })
    expect(next.pendingPhase).toBeNull()
  })

  it('STAGE_PHASE on a different phase replaces whatever was staged', () => {
    const state = { ...initialState(), phase: 'Cut' as const, pendingPhase: 'Bulk' as const }
    const next = reducer(state, { type: 'STAGE_PHASE', phase: 'Maintain' })
    expect(next.pendingPhase).toBe('Maintain')
  })

  it('COMMIT_PHASE_CHANGE with nothing staged is a no-op', () => {
    const state = { ...initialState(), phase: 'Cut' as const, pendingPhase: null }
    const next = reducer(state, { type: 'COMMIT_PHASE_CHANGE' })
    expect(next.phase).toBe('Cut')
    expect(next.pendingPhase).toBeNull()
    expect(next.phaseUndo).toBeNull()
  })

  it('COMMIT_PHASE_CHANGE applies the staged phase and stashes the pre-change state for undo', () => {
    const state = {
      ...initialState(),
      phase: 'Cut' as const,
      phaseStart: '2026-08-03',
      phaseLog: [{ start: '2026-08-03', name: 'Cut' as const }],
      pendingPhase: 'Bulk' as const,
    }
    const next = reducer(state, { type: 'COMMIT_PHASE_CHANGE' })
    expect(next.phase).toBe('Bulk')
    expect(next.phaseStart).toBe(today())
    expect(next.phaseLog[next.phaseLog.length - 1]).toEqual({ start: today(), name: 'Bulk', kind: 'phase' })
    expect(next.pendingPhase).toBeNull()
    expect(next.phaseUndo).toEqual({ phase: 'Cut', phaseStart: '2026-08-03', phaseLog: state.phaseLog, weeklyTarget: -1.0 })
  })

  it('UNDO_PHASE_CHANGE with nothing stashed is a no-op', () => {
    const state = { ...initialState(), phaseUndo: null }
    const next = reducer(state, { type: 'UNDO_PHASE_CHANGE' })
    expect(next).toBe(state)
  })

  it('UNDO_PHASE_CHANGE restores the stashed phase/phaseStart/phaseLog and clears the stash + toast', () => {
    const staged = {
      ...initialState(),
      phase: 'Cut' as const,
      phaseStart: '2026-08-03',
      phaseLog: [{ start: '2026-08-03', name: 'Cut' as const }],
      pendingPhase: 'Bulk' as const,
    }
    const committed = reducer(staged, { type: 'COMMIT_PHASE_CHANGE' })
    const withToast = reducer(committed, { type: 'SHOW_TOAST', message: 'Bulk started' })
    const undone = reducer(withToast, { type: 'UNDO_PHASE_CHANGE' })
    expect(undone.phase).toBe('Cut')
    expect(undone.phaseStart).toBe('2026-08-03')
    expect(undone.phaseLog).toEqual(staged.phaseLog)
    expect(undone.phaseUndo).toBeNull()
    expect(undone.toast).toBeNull()
  })

  it('CLEAR_TOAST also drops a pending undo stash — undo only lives as long as its toast', () => {
    const state = { ...initialState(), toast: 'Bulk started', phaseUndo: { phase: 'Cut' as const, phaseStart: '2026-08-03', phaseLog: [], weeklyTarget: -1 } }
    const next = reducer(state, { type: 'CLEAR_TOAST' })
    expect(next.toast).toBeNull()
    expect(next.phaseUndo).toBeNull()
  })
})

describe('reducer — SET_PHASE_WEEK', () => {
  it('sets phaseStart so the week counter reads the requested week as of today', () => {
    const state = initialState()
    const next = reducer(state, { type: 'SET_PHASE_WEEK', week: 4 })
    const impliedWeek = Math.floor(diffDays(mondayOf(next.phaseStart), today()) / 7) + 1
    expect(impliedWeek).toBe(4)
  })

  it('clamps to a minimum of week 1', () => {
    const state = initialState()
    const next = reducer(state, { type: 'SET_PHASE_WEEK', week: 0 })
    expect(next.phaseStart).toBe(mondayOf(today()))
  })

  it('does not touch phaseLog', () => {
    const state = { ...initialState(), phaseLog: [{ start: '2026-08-03', name: 'Cut' as const }] }
    const next = reducer(state, { type: 'SET_PHASE_WEEK', week: 6 })
    expect(next.phaseLog).toBe(state.phaseLog)
  })
})

describe('reducer — LOG_FOLDED_WEEK vs SET_PHASE (the phase-model split)', () => {
  const cutLog = [{ start: '2026-08-03', name: 'Cut' as const, kind: 'phase' as const }]

  it('LOG_FOLDED_WEEK appends a week tag but leaves phase/phaseStart untouched', () => {
    const state = { ...initialState(), phase: 'Cut' as const, phaseStart: '2026-08-03', phaseLog: cutLog }
    const next = reducer(state, { type: 'LOG_FOLDED_WEEK', name: 'Deload' })
    expect(next.phase).toBe('Cut') // unchanged — still a Cut, just a Deload week within it
    expect(next.phaseStart).toBe('2026-08-03') // week counter keeps running
    expect(next.phaseLog[next.phaseLog.length - 1]).toEqual({ start: today(), name: 'Deload', kind: 'week' })
  })

  it('LOG_FOLDED_WEEK works the same for Maintain', () => {
    const state = {
      ...initialState(),
      phase: 'Bulk' as const,
      phaseStart: '2026-06-01',
      phaseLog: [{ start: '2026-06-01', name: 'Bulk' as const, kind: 'phase' as const }],
    }
    const next = reducer(state, { type: 'LOG_FOLDED_WEEK', name: 'Maintain' })
    expect(next.phase).toBe('Bulk')
    expect(next.phaseStart).toBe('2026-06-01')
    expect(next.phaseLog[next.phaseLog.length - 1]).toEqual({ start: today(), name: 'Maintain', kind: 'week' })
  })

  it('SET_PHASE behavior is unchanged by the split — still a real phase change', () => {
    const state = { ...initialState(), phase: 'Cut' as const, phaseStart: '2026-08-03' }
    const next = reducer(state, { type: 'SET_PHASE', phase: 'Maintain' })
    expect(next.phase).toBe('Maintain') // SET_PHASE can still make Maintain the real ongoing phase
    expect(next.phaseStart).toBe(today()) // and it does reset the counter, unlike LOG_FOLDED_WEEK
    expect(next.phaseLog[next.phaseLog.length - 1]).toEqual({ start: today(), name: 'Maintain', kind: 'phase' })
  })

  it('a folded week logged the same ISO week as a real phase change is superseded by it (last-wins dedupe)', () => {
    // A phase change landing on a tagged week simply replaces the tag (one entry per week).
    const state = { ...initialState(), phase: 'Cut' as const, phaseStart: '2026-08-03', phaseLog: cutLog }
    const afterFold = reducer(state, { type: 'LOG_FOLDED_WEEK', name: 'Deload' })
    const afterPhaseChange = reducer(afterFold, { type: 'SET_PHASE', phase: 'Bulk' })
    const thisWeekEntries = afterPhaseChange.phaseLog.filter((p) => mondayOf(p.start) === mondayOf(today()))
    expect(thisWeekEntries).toEqual([{ start: today(), name: 'Bulk', kind: 'phase' }])
  })
})

describe('reducer — SET_TREND_WINDOW_MODE', () => {
  it('sets trendWindowMode independently of trendWindow', () => {
    const state = { ...initialState(), trendWindow: 26 as const }
    const next = reducer(state, { type: 'SET_TREND_WINDOW_MODE', mode: 'phaseStart' })
    expect(next.trendWindowMode).toBe('phaseStart')
    expect(next.trendWindow).toBe(26) // untouched — not a TrendWindow union widen
  })
})

describe('reducer — SET_PROTEIN_TARGET', () => {
  it('defaults to 1.0 g/lb', () => {
    expect(initialState().proteinTargetPerLb).toBe(1.0)
  })

  it('sets the target, clamped to the 0.70 floor and the 3.0 DB cap', () => {
    const s = initialState()
    expect(reducer(s, { type: 'SET_PROTEIN_TARGET', value: 1.15 }).proteinTargetPerLb).toBe(1.15)
    expect(reducer(s, { type: 'SET_PROTEIN_TARGET', value: 0.65 }).proteinTargetPerLb).toBe(0.7)
    expect(reducer(s, { type: 'SET_PROTEIN_TARGET', value: 3.4 }).proteinTargetPerLb).toBe(3.0)
  })

  it('a HYDRATE without the field (an old cache or settings op) keeps the current value', () => {
    const s = { ...initialState(), proteinTargetPerLb: 1.1 }
    expect(reducer(s, { type: 'HYDRATE', state: { unit: 'kg' } }).proteinTargetPerLb).toBe(1.1)
  })
})

describe('reducer — MERGE_NUTRITION', () => {
  it('upserts by date with the incoming value winning, sorted ascending', () => {
    const state = {
      ...initialState(),
      nutrition: [
        { date: '2026-08-10', kcal: 2000 },
        { date: '2026-08-12', kcal: 2100 },
      ],
    }
    const next = reducer(state, {
      type: 'MERGE_NUTRITION',
      entries: [
        { date: '2026-08-12', kcal: 2250 }, // updates
        { date: '2026-08-11', kcal: 1950 }, // inserts, out of order
      ],
    })
    expect(next.nutrition).toEqual([
      { date: '2026-08-10', kcal: 2000 },
      { date: '2026-08-11', kcal: 1950 },
      { date: '2026-08-12', kcal: 2250 },
    ])
  })

  it('is a no-op (same reference) when given an empty list', () => {
    const state = { ...initialState(), nutrition: [{ date: '2026-08-10', kcal: 2000 }] }
    const next = reducer(state, { type: 'MERGE_NUTRITION', entries: [] })
    expect(next).toBe(state)
  })
})

describe('reducer — TAP_KEY (keypad overtype)', () => {
  it('overtypes a pristine (prefilled) value on the first tap instead of appending', () => {
    const state = { ...initialState(), keypadValue: '183.4', keypadPristine: true }
    const next = reducer(state, { type: 'TAP_KEY', key: '1' })
    expect(next.keypadValue).toBe('1') // not "183.41"
    expect(next.keypadPristine).toBe(false)
  })

  it('backspace on a pristine value clears it entirely rather than trimming one character', () => {
    const state = { ...initialState(), keypadValue: '183.4', keypadPristine: true }
    const next = reducer(state, { type: 'TAP_KEY', key: '⌫' })
    expect(next.keypadValue).toBe('')
  })

  it('appends normally once no longer pristine (after the first tap)', () => {
    const state = { ...initialState(), keypadValue: '1', keypadPristine: false }
    const next = reducer(state, { type: 'TAP_KEY', key: '8' })
    expect(next.keypadValue).toBe('18')
  })

  it('OPEN_SHEET marks pristine only when there is something to prefill', () => {
    const withEntry = { ...initialState(), entries: [{ date: '2026-08-24', lbs: 183.4 }] }
    const opened = reducer(withEntry, { type: 'OPEN_SHEET', sheet: '2026-08-24' })
    expect(opened.keypadPristine).toBe(true)

    const emptyDay = reducer(withEntry, { type: 'OPEN_SHEET', sheet: '2026-08-25' })
    expect(emptyDay.keypadPristine).toBe(false)
  })
})

describe('reducer — SET_TRENDS_VIEW', () => {
  it('sets trendsView, defaulting to weight', () => {
    const state = initialState()
    expect(state.trendsView).toBe('weight')

    const next = reducer(state, { type: 'SET_TRENDS_VIEW', view: 'energy' })
    expect(next.trendsView).toBe('energy')

    const back = reducer(next, { type: 'SET_TRENDS_VIEW', view: 'weight' })
    expect(back.trendsView).toBe('weight')
  })
})

describe('reducer — TOGGLE_MAINTENANCE_WINDOW', () => {
  it('opens a closed row and closes it again on a second toggle of the same date', () => {
    const state = initialState()
    const opened = reducer(state, { type: 'TOGGLE_MAINTENANCE_WINDOW', date: '2026-08-03' })
    expect(opened.openMaintenanceWindow).toBe('2026-08-03')

    const closed = reducer(opened, { type: 'TOGGLE_MAINTENANCE_WINDOW', date: '2026-08-03' })
    expect(closed.openMaintenanceWindow).toBe(null)
  })

  it('switches to a different row rather than opening both at once', () => {
    const state = { ...initialState(), openMaintenanceWindow: '2026-08-03' }
    const next = reducer(state, { type: 'TOGGLE_MAINTENANCE_WINDOW', date: '2026-08-17' })
    expect(next.openMaintenanceWindow).toBe('2026-08-17')
  })

  it('is independent of openWeek — toggling one never touches the other', () => {
    const state = { ...initialState(), openWeek: '2026-08-03' }
    const next = reducer(state, { type: 'TOGGLE_MAINTENANCE_WINDOW', date: '2026-08-03' })
    expect(next.openMaintenanceWindow).toBe('2026-08-03')
    expect(next.openWeek).toBe('2026-08-03') // unchanged, not cleared by the other field's toggle
  })
})

describe('reducer — MERGE_NUTRITION', () => {
  it('stores incoming macros, and keeps stored macros the incoming read does not know', () => {
    const state = { ...initialState(), nutrition: [{ date: '2026-08-05', kcal: 2000, carbsG: 250, proteinG: 160, fatG: 70 }] }
    const next = reducer(state, {
      type: 'MERGE_NUTRITION',
      entries: [
        { date: '2026-08-05', kcal: 2100, proteinG: 170, fatG: null },
        { date: '2026-08-06', kcal: 1900, carbsG: 200, proteinG: 150, fatG: 60 },
      ],
    })
    expect(next.nutrition).toEqual([
      { date: '2026-08-05', kcal: 2100, carbsG: 250, proteinG: 170, fatG: 70 },
      { date: '2026-08-06', kcal: 1900, carbsG: 200, proteinG: 150, fatG: 60 },
    ])
  })
})

describe('reducer — phase kinds', () => {
  const thisMonday = mondayOf(today())
  const nextMonday = addDays(thisMonday, 7)

  it('the initial default phase log is a Cut phase start', () => {
    expect(initialState().phaseLog).toEqual([{ start: today(), name: 'Cut', kind: 'phase' }])
  })

  it('COMMIT_PHASE_CHANGE, SET_PHASE and RESTART_PHASE write kind phase; LOG_FOLDED_WEEK writes kind week', () => {
    const base = { ...initialState(), phase: 'Cut' as const, phaseLog: [{ start: '2026-08-03', name: 'Cut' as const }] }
    const committed = reducer({ ...base, pendingPhase: 'Maintain' as const }, { type: 'COMMIT_PHASE_CHANGE' })
    expect(committed.phaseLog.at(-1)).toEqual({ start: today(), name: 'Maintain', kind: 'phase' })
    expect(reducer(base, { type: 'SET_PHASE', phase: 'Bulk' }).phaseLog.at(-1)?.kind).toBe('phase')
    expect(reducer(base, { type: 'RESTART_PHASE' }).phaseLog.at(-1)).toEqual({ start: today(), name: 'Cut', kind: 'phase' })
    expect(reducer(base, { type: 'LOG_FOLDED_WEEK', name: 'Maintain' }).phaseLog.at(-1)?.kind).toBe('week')
  })

  it('a week tag in the current phase start week takes the week and moves the phase start to next Monday', () => {
    const state = {
      ...initialState(),
      phase: 'Maintain' as const,
      phaseStart: thisMonday,
      phaseLog: [
        { start: '2026-08-03', name: 'Cut' as const, kind: 'phase' as const },
        { start: thisMonday, name: 'Maintain' as const, kind: 'phase' as const },
      ],
    }
    const next = reducer(state, { type: 'LOG_FOLDED_WEEK', name: 'Deload' })
    expect(next.phaseLog).toEqual([
      { start: '2026-08-03', name: 'Cut', kind: 'phase' },
      { start: today(), name: 'Deload', kind: 'week' },
      { start: nextMonday, name: 'Maintain', kind: 'phase' },
    ])
    expect(next.phaseStart).toBe(nextMonday)
    expect(next.phase).toBe('Maintain')
  })

  it('moves a legacy Cut row (kind week) too — Cut/Bulk rows are phase starts whatever their kind', () => {
    const state = { ...initialState(), phase: 'Cut' as const, phaseStart: today(), phaseLog: [{ start: today(), name: 'Cut' as const, kind: 'week' as const }] }
    const next = reducer(state, { type: 'LOG_FOLDED_WEEK', name: 'Maintain' })
    expect(next.phaseLog).toEqual([
      { start: today(), name: 'Maintain', kind: 'week' },
      { start: nextMonday, name: 'Cut', kind: 'phase' },
    ])
    expect(next.phaseStart).toBe(nextMonday)
  })

  it('a second tag in the same week just replaces the first; the moved phase start stays put', () => {
    const state = { ...initialState(), phase: 'Cut' as const, phaseStart: today(), phaseLog: [{ start: today(), name: 'Cut' as const, kind: 'phase' as const }] }
    const once = reducer(state, { type: 'LOG_FOLDED_WEEK', name: 'Deload' })
    const twice = reducer(once, { type: 'LOG_FOLDED_WEEK', name: 'Maintain' })
    expect(twice.phaseLog).toEqual([
      { start: today(), name: 'Maintain', kind: 'week' },
      { start: nextMonday, name: 'Cut', kind: 'phase' },
    ])
    expect(twice.phaseStart).toBe(nextMonday)
  })

  it('a phase change after a tag pushed the phase start forward rewrites that future start too', () => {
    const state = { ...initialState(), phase: 'Cut' as const, phaseStart: today(), phaseLog: [{ start: today(), name: 'Cut' as const, kind: 'phase' as const }] }
    const tagged = reducer(state, { type: 'LOG_FOLDED_WEEK', name: 'Deload' })
    const bulk = reducer({ ...tagged, pendingPhase: 'Bulk' as const }, { type: 'COMMIT_PHASE_CHANGE' })
    expect(bulk.phaseLog).toEqual([
      { start: today(), name: 'Bulk', kind: 'phase' },
      { start: nextMonday, name: 'Bulk', kind: 'phase' },
    ])
    expect(bulk.phaseStart).toBe(today())
  })

  it('the sync diff picks up both rows a displacing tag touches (what AppContext upserts)', () => {
    const state = { ...initialState(), phase: 'Cut' as const, phaseStart: today(), phaseLog: [{ start: today(), name: 'Cut' as const, kind: 'phase' as const }] }
    const next = reducer(state, { type: 'LOG_FOLDED_WEEK', name: 'Deload' })
    expect(changedPhaseRows(state.phaseLog, next.phaseLog)).toEqual(next.phaseLog)
    // An ordinary tag elsewhere in a phase changes only its own row.
    const mid = { ...state, phaseStart: '2026-08-03', phaseLog: [{ start: '2026-08-03', name: 'Cut' as const }] }
    const tagged = reducer(mid, { type: 'LOG_FOLDED_WEEK', name: 'Deload' })
    expect(changedPhaseRows(mid.phaseLog, tagged.phaseLog)).toEqual([{ start: today(), name: 'Deload', kind: 'week' }])
  })

  it('starting a phase sets its default weekly target; undo restores the old one', () => {
    const base = { ...initialState(), phase: 'Cut' as const, weeklyTarget: -1.4, phaseLog: [{ start: '2026-08-03', name: 'Cut' as const }] }
    const maintain = reducer({ ...base, pendingPhase: 'Maintain' as const }, { type: 'COMMIT_PHASE_CHANGE' })
    expect(maintain.weeklyTarget).toBe(0)
    expect(maintain.phaseUndo?.weeklyTarget).toBe(-1.4)
    expect(reducer(maintain, { type: 'UNDO_PHASE_CHANGE' }).weeklyTarget).toBe(-1.4)

    const bulk = reducer({ ...maintain, pendingPhase: 'Bulk' as const }, { type: 'COMMIT_PHASE_CHANGE' })
    expect(bulk.weeklyTarget).toBe(0.5)
    const cut = reducer({ ...bulk, pendingPhase: 'Cut' as const }, { type: 'COMMIT_PHASE_CHANGE' })
    expect(cut.weeklyTarget).toBe(-1.0)
    expect(reducer(cut, { type: 'UNDO_PHASE_CHANGE' }).weeklyTarget).toBe(0.5)
  })

  it('RESTART_PHASE leaves the weekly target alone', () => {
    const state = { ...initialState(), phase: 'Cut' as const, weeklyTarget: -1.4 }
    expect(reducer(state, { type: 'RESTART_PHASE' }).weeklyTarget).toBe(-1.4)
  })
})
