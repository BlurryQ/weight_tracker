import { buildChartGeometry } from '../lib/chartGeometry'
import { mondayOf, today as todayIso } from '../lib/dates'
import { sgn, toDisplay, toLbs } from '../lib/format'
import {
  completionRatio,
  currentDir,
  fitQualityLabel,
  foldedWeeks,
  phaseAnchoredShowN,
  phaseSpans,
  projectionWeeks,
  signColor,
  solveByDate,
  solveByWeight,
  weeklyAverages,
  type SignColor,
} from '../lib/math'
import { useState } from 'react'
import { useApp } from '../store/AppContext'
import { WeightChart } from '../components/chart/WeightChart'
import { ReachCard } from '../components/entry/ReachCard'
import { SegmentedControl } from '../components/ui/SegmentedControl'
import { CurrentWindowModule } from './trends/CurrentWindowModule'
import { MaintenanceTrendModule } from './trends/MaintenanceTrendModule'
import { WindowControls } from './trends/windowControls'

const SIGN_COLOR: Record<SignColor, string> = {
  lime: 'var(--sign-good)', // +/- deltas stay green/red, independent of the accent hue
  red: 'var(--sign-bad)',
  grey: 'var(--text-muted)',
}

const VIEW_OPTIONS: { value: 'weight' | 'energy'; label: string }[] = [
  { value: 'weight', label: 'Weight' },
  { value: 'energy', label: 'Energy' },
]

/** PHASE mode's fit-span choice: 'recent' keeps the fit capped at 13 trailing weeks so it
 * reflects current pace; 'wholePhase' fits every displayed (i.e. current-phase) point instead —
 * see the fitK computation in Trends() for exactly how each maps to a fit length. Local UI state
 * only, deliberately not persisted — see the module-level comment on FIT_SPAN_LABELS' consumer. */
type FitSpanMode = 'recent' | 'wholePhase'

const FIT_SPAN_LABELS: Record<FitSpanMode, string> = {
  recent: 'recent',
  wholePhase: 'whole phase',
}

/** A thin single-line fit-span picker — same visual pattern as PhaseAnchorLine (shared, in
 * trends/windowControls), appears only alongside it in PHASE mode. Lets the fit line switch between the capped-at-13-week "recent"
 * rate (the default, matching every other window chip's intent) and an uncapped fit over the
 * entire current phase. */
function FitSpanLine({ mode, onChange }: { mode: FitSpanMode; onChange: (mode: FitSpanMode) => void }) {
  const modes = ['recent', 'wholePhase'] as const

  return (
    <div style={{ marginTop: 6, display: 'flex', alignItems: 'baseline', gap: 5, lineHeight: '18px', whiteSpace: 'nowrap' }}>
      <span style={{ font: '500 10px "IBM Plex Mono", monospace', color: 'var(--text-dim)' }}>fit:</span>
      {modes.map((m, i) => (
        <span key={m} style={{ display: 'inline-flex', alignItems: 'baseline', gap: 5 }}>
          <button
            type="button"
            onClick={() => onChange(m)}
            style={{
              cursor: 'pointer',
              font: mode === m ? '700 10px "IBM Plex Mono", monospace' : '500 10px "IBM Plex Mono", monospace',
              color: mode === m ? 'var(--accent)' : 'var(--text-dim)',
            }}
          >
            {FIT_SPAN_LABELS[m]}
          </button>
          {i < modes.length - 1 && <span style={{ color: 'var(--text-dim)' }}>·</span>}
        </span>
      ))}
    </div>
  )
}

function StatCard({ label, value, color, note }: { label: string; value: string; color?: string; note?: string }) {
  return (
    <div style={{ flex: 1, padding: '12px 12px 13px', borderRadius: 14, background: 'var(--surface)' }}>
      <div
        style={{
          font: '600 9px/1 "Barlow Condensed", sans-serif',
          letterSpacing: '0.16em',
          textTransform: 'uppercase',
          color: 'var(--text-dim)',
        }}
      >
        {label}
      </div>
      <div style={{ marginTop: 7, font: '700 25px/1 "Barlow Condensed", sans-serif', color: color ?? 'var(--text-secondary)' }}>
        {value}
      </div>
      {note && <div style={{ marginTop: 3, font: '500 9px "IBM Plex Mono", monospace', color: 'var(--text-dim)' }}>{note}</div>}
    </div>
  )
}

export function Trends() {
  const { state, dispatch } = useApp()
  const { entries, phase, phaseLog, unit, trendWindow, trendWindowMode, solveMode, targetLbs, targetWeeks, trendsView } = state
  const today = todayIso()

  // Local-only: which fit span PHASE mode uses. Not persisted (no store field, no localStorage/
  // Supabase key) — resets to 'recent' on every mount, matching every window chip's default fit
  // behavior unless the user actively opts into 'wholePhase' this session.
  const [fitSpanMode, setFitSpanMode] = useState<FitSpanMode>('recent')

  const weekly = weeklyAverages(entries)
  const dir = currentDir(phase, phaseLog)
  const spans = phaseSpans(phaseLog)

  // The main chart's window: either the fixed chip count, or a span anchored to a phase-log
  // event (see phaseAnchoredShowN). fitK follows the same halving rule either way, capped at 13
  // under phase-anchor mode so the fit line stays recent rather than spanning a whole cut/bulk —
  // unless fitSpanMode is 'wholePhase', which drops both the halving and the cap entirely and
  // fits every displayed (i.e. current-phase) point instead.
  const showN =
    trendWindowMode === 'weeks' ? trendWindow : phaseAnchoredShowN(weekly, phaseLog, trendWindowMode)
  const fitK =
    trendWindowMode === 'weeks'
      ? trendWindow === 99
        ? weekly.length
        : Math.max(4, Math.round(trendWindow / 2))
      : fitSpanMode === 'wholePhase'
        ? showN
        : Math.min(13, Math.max(4, Math.round(showN / 2)))

  // Reach tracks the selected window's own slope — the same phase-scoped fit the FIT SLOPE card
  // and the chart's trend line use (geometry.slope) — rather than a fixed 4-week rate, so the
  // window chip is the one smoothing control and Reach never disagrees with FIT SLOPE. That
  // slope is fwd-independent (buildChartGeometry's `fwd` only extends the drawn projection, it
  // doesn't change the fit), but the chart's own forward projection needs Reach's solved
  // weeks-out first — so a cheap throwaway first pass (fwd: 0) gets just the slope, breaking
  // what would otherwise be a circular dependency, before the real geometry is built below.
  const slopeGeometry = buildChartGeometry(
    weekly,
    spans,
    { W: 316, H: 184, gutter: 32, showN, fitK, fwd: 0, gridN: 5 },
    (lbs) => toDisplay(lbs, unit),
    foldedWeeks(phaseLog),
    state.weeklyTarget,
  )

  const lastWeekly = weekly[weekly.length - 1]
  const current = lastWeekly ? lastWeekly.lbs : 0
  const lastMonday = lastWeekly ? lastWeekly.monday : mondayOf(today)
  const reachCtx = { current, slopeLbs: toLbs(slopeGeometry.slope, unit), lastMonday }
  const weightResult = solveByWeight(reachCtx, targetLbs)
  const dateResult = solveByDate(reachCtx, targetWeeks)
  const solveWeeks = projectionWeeks(solveMode, targetWeeks, weightResult)

  const geometry = buildChartGeometry(
    weekly,
    spans,
    { W: 316, H: 184, gutter: 32, showN, fitK, fwd: solveWeeks, gridN: 5 },
    (lbs) => toDisplay(lbs, unit),
    foldedWeeks(phaseLog),
    state.weeklyTarget,
  )

  // completionRatio already clamps to the first-ever entry, so a big sentinel safely means "all".
  const completion = completionRatio(entries, trendWindowMode === 'weeks' && trendWindow === 99 ? 9999 : showN, today)

  // geometry.last/first/slope/projVal are already in display units (the chart fits and
  // projects on converted points — the one deliberate exception to "convert only at the
  // display boundary"), so these must NOT be run through toDisplay again.
  const change = geometry.last - geometry.first
  // Maintain's ±0.2 lb tolerance is per week, so grade the window's change by its weekly rate
  // there; Cut/Bulk only care about the sign, which the total and the rate share.
  const shownWeeks = Math.min(showN, weekly.length)
  const changeForColor = dir === 'Maintain' ? change / Math.max(1, shownWeeks - 1) : change

  return (
    <div style={{ padding: '0 20px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
        <span
          style={{
            font: '700 25px/1 "Barlow Condensed", sans-serif',
            letterSpacing: '0.02em',
            textTransform: 'uppercase',
            color: 'var(--text-primary)',
          }}
        >
          Trends
        </span>
      </div>

      <div style={{ marginTop: 10 }}>
        <SegmentedControl
          size="lg"
          value={trendsView}
          onChange={(view) => dispatch({ type: 'SET_TRENDS_VIEW', view })}
          options={VIEW_OPTIONS}
        />
      </div>

      {trendsView === 'weight' ? (
        <>
          <div style={{ marginTop: 14, font: '500 10px "IBM Plex Mono", monospace', color: 'var(--text-dim)' }}>
            {completion.logged}/{completion.possible} days · {completion.label}
          </div>

          <ReachCard
            unit={unit}
            solveMode={solveMode}
            onSolveModeChange={(mode) => dispatch({ type: 'SET_SOLVE_MODE', mode })}
            targetLbs={targetLbs}
            targetWeeks={targetWeeks}
            onEditTarget={() => dispatch({ type: 'OPEN_SHEET', sheet: 'target' })}
            onWeeksChange={(weeks) => dispatch({ type: 'SET_TARGET_WEEKS', value: weeks })}
            current={current}
            slopeLbs={toLbs(geometry.slope, unit)}
            weightResult={weightResult}
            dateResult={dateResult}
          />

          <div style={{ marginTop: 20 }}>
            <WeightChart geometry={geometry} W={316} H={184} gutter={32} variant="trends" />
          </div>

          <WindowControls phaseExtra={<FitSpanLine mode={fitSpanMode} onChange={setFitSpanMode} />} />

          <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
            <StatCard label="Change" value={sgn(change)} color={SIGN_COLOR[signColor(toLbs(changeForColor, unit), dir)]} />
            <StatCard
              label="Fit slope"
              value={sgn(geometry.slope, 2) + '/wk'}
              color={SIGN_COLOR[signColor(toLbs(geometry.slope, unit), dir)]}
            />
            <StatCard label="R²" value={geometry.r2.toFixed(2)} note={fitQualityLabel(geometry.r2)} />
          </div>
        </>
      ) : (
        <>
          <section style={{ marginTop: 14, padding: '14px 15px', borderRadius: 14, background: 'var(--surface)' }}>
            <CurrentWindowModule />
          </section>

          <section style={{ marginTop: 14, padding: '14px 15px', borderRadius: 14, background: 'var(--surface)' }}>
            <MaintenanceTrendModule />
          </section>
        </>
      )}
    </div>
  )
}
