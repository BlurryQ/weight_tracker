import { addDays, today as todayIso } from '../lib/dates'
import { dataCheckFlags, finishedDays, headlineWeekLabel, weekPhases, weeklyMacros, windowMondays } from '../lib/macros'
import { phaseAnchoredShowN, weeklyAverages } from '../lib/math'
import { useApp } from '../store/AppContext'
import { DataCheckCard } from './lab/DataCheckCard'
import { MacrosCard } from './lab/MacrosCard'
import { ProteinTargetModule } from './setup/ProteinTargetModule'

// The Lab screen — a staging area for analytics that aren't ready to graduate to their real
// home on Today/Trends/Setup. Reached from a row on Setup, not a nav tab. Currently staging:
// Macros (protein per lb/kg, the weekly macro split, a kcal-vs-macros data check) and the
// protein target it compares against. The target block is self-contained
// (setup/ProteinTargetModule) so it moves to Setup, below "Weekly target", in one line.

const MONO = '"IBM Plex Mono", monospace'
const COND = '"Barlow Condensed", sans-serif'

const ddmm = (iso: string) => iso.slice(8, 10) + '/' + iso.slice(5, 7)
/** "26/10–20/12", or with years ("22/12/25–20/12/26") once the window crosses a year, so a
 * 1Y or ALLTIME note can't read as a few days. */
const windowSpan = (from: string, to: string) =>
  from.slice(0, 4) === to.slice(0, 4)
    ? `${ddmm(from)}–${ddmm(to)}`
    : `${ddmm(from)}/${from.slice(2, 4)}–${ddmm(to)}/${to.slice(2, 4)}`

export function Lab() {
  const { state, dispatch } = useApp()
  const { entries, phaseLog, unit, trendWindow, trendWindowMode, proteinTargetPerLb } = state
  // Finished days only: today is still being logged in MFP.
  const today = todayIso()
  const nutrition = finishedDays(state.nutrition, today)

  // The window is Trends' window, worked out exactly as Trends does.
  const weekly = weeklyAverages(entries)
  const showN = trendWindowMode === 'weeks' ? trendWindow : phaseAnchoredShowN(weekly, phaseLog, trendWindowMode)
  const mondays = windowMondays(weekly, nutrition, showN)
  const weeks = weeklyMacros(nutrition, weekly, mondays, proteinTargetPerLb)
  const phases = weekPhases(mondays, phaseLog)

  const from = mondays[0]
  const to = mondays.length ? addDays(mondays[mondays.length - 1], 6) : undefined
  const flags = from && to ? dataCheckFlags(nutrition, from, to) : []
  const windowNote =
    from && to ? `${mondays.length} ${mondays.length === 1 ? 'week' : 'weeks'} · ${windowSpan(from, to)}` : 'No weeks yet'

  return (
    <div style={{ padding: '0 20px 20px' }}>
      <button
        type="button"
        onClick={() => dispatch({ type: 'SET_SCREEN', screen: 'setup' })}
        style={{
          cursor: 'pointer',
          background: 'transparent',
          border: 'none',
          padding: 0,
          font: `500 10px/1 ${MONO}`,
          color: 'var(--text-dim)',
        }}
      >
        ← Setup
      </button>

      <div style={{ marginTop: 10 }}>
        <span
          style={{
            font: `700 25px/1 ${COND}`,
            letterSpacing: '0.02em',
            textTransform: 'uppercase',
            color: 'var(--text-primary)',
          }}
        >
          Lab
        </span>
      </div>

      <div style={{ marginTop: 8, font: `500 10px/1.6 ${MONO}`, color: 'var(--text-dim)' }}>
        Staging for new analytics.
      </div>

      <MacrosCard weeks={weeks} phases={phases} unit={unit} targetPerLb={proteinTargetPerLb} windowNote={windowNote} weekLabel={(monday) => headlineWeekLabel(monday, today)} />

      <DataCheckCard flags={flags} />

      <div style={{ marginTop: 20, display: 'flex', alignItems: 'baseline', gap: 10 }}>
        <span
          style={{
            font: `600 9.5px/1 ${COND}`,
            letterSpacing: '0.2em',
            textTransform: 'uppercase',
            color: 'var(--text-dim)',
          }}
        >
          Setup
        </span>
        <span style={{ font: `500 9.5px/1 ${MONO}`, color: 'var(--text-dim)' }}>moves to Setup when this leaves Lab</span>
      </div>
      <div style={{ marginTop: 10 }}>
        <ProteinTargetModule />
      </div>
    </div>
  )
}
