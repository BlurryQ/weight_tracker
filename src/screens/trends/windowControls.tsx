import type { ReactNode } from 'react'
import { hasFoldedWeek, type PhaseAnchorMode } from '../../lib/math'
import { useApp } from '../../store/AppContext'
import type { TrendWindow } from '../../store/types'
import { SegmentedControl } from '../../components/ui/SegmentedControl'

// The chart window picker shared by Trends' weight view and the Lab's Macros card. Both read and
// write the same persisted trendWindow / trendWindowMode, so moving the window in one place moves
// it in the other. Only the controls live here — what each screen does with the window (Trends'
// fit span, the Macros bars) stays with that screen.

const WINDOW_OPTIONS: { value: TrendWindow | 'phase'; label: string }[] = [
  { value: 8, label: '8W' },
  { value: 13, label: '3M' },
  { value: 26, label: '6M' },
  { value: 52, label: '1Y' },
  { value: 99, label: 'ALLTIME' },
  { value: 'phase', label: 'PHASE' },
]

const ANCHOR_LABELS: Record<PhaseAnchorMode, string> = {
  phaseStart: 'this phase',
  lastDeload: 'last deload',
  lastMaintain: 'last maintain',
}

/** A thin single-line anchor picker — appears only while PHASE is the active window segment.
 * Unavailable anchors (no Deload/Maintain week logged yet) are hidden outright rather than shown
 * disabled, so the line never reserves space for a toggle that can't do anything. */
export function PhaseAnchorLine({
  mode,
  onChange,
  available,
}: {
  mode: PhaseAnchorMode
  onChange: (mode: PhaseAnchorMode) => void
  available: Record<PhaseAnchorMode, boolean>
}) {
  const anchors = (['phaseStart', 'lastDeload', 'lastMaintain'] as const).filter((a) => available[a])

  return (
    <div style={{ marginTop: 8, display: 'flex', alignItems: 'baseline', gap: 5, lineHeight: '18px', whiteSpace: 'nowrap' }}>
      <span style={{ font: '500 10px "IBM Plex Mono", monospace', color: 'var(--text-dim)' }}>anchored:</span>
      {anchors.map((a, i) => (
        <span key={a} style={{ display: 'inline-flex', alignItems: 'baseline', gap: 5 }}>
          <button
            type="button"
            onClick={() => onChange(a)}
            style={{
              cursor: 'pointer',
              font: mode === a ? '700 10px "IBM Plex Mono", monospace' : '500 10px "IBM Plex Mono", monospace',
              color: mode === a ? 'var(--accent)' : 'var(--text-dim)',
            }}
          >
            {ANCHOR_LABELS[a]}
          </button>
          {i < anchors.length - 1 && <span style={{ color: 'var(--text-dim)' }}>·</span>}
        </span>
      ))}
    </div>
  )
}

/** The "Window" label, the 8W…PHASE segmented control and (in PHASE mode) the anchor line.
 * `phaseExtra` renders right after the anchor line, only in PHASE mode — Trends puts its
 * fit-span picker there. */
export function WindowControls({ phaseExtra }: { phaseExtra?: ReactNode }) {
  const { state, dispatch } = useApp()
  const { phaseLog, trendWindow, trendWindowMode } = state

  const anchorAvailable: Record<PhaseAnchorMode, boolean> = {
    phaseStart: true,
    lastDeload: hasFoldedWeek(phaseLog, 'Deload'),
    lastMaintain: hasFoldedWeek(phaseLog, 'Maintain'),
  }

  return (
    <>
      <div style={{ marginTop: 20 }}>
        <span
          style={{
            font: '600 9.5px/1 "Barlow Condensed", sans-serif',
            letterSpacing: '0.2em',
            textTransform: 'uppercase',
            color: 'var(--text-dim)',
          }}
        >
          Window
        </span>
      </div>

      <div style={{ marginTop: 8 }}>
        <SegmentedControl
          size="lg"
          value={trendWindowMode === 'weeks' ? trendWindow : 'phase'}
          onChange={(picked) => {
            if (picked === 'phase') {
              // Clicking PHASE while it's already the active segment leaves whichever anchor
              // was picked alone — only a fresh weeks -> phase transition needs a default.
              if (trendWindowMode === 'weeks') dispatch({ type: 'SET_TREND_WINDOW_MODE', mode: 'phaseStart' })
            } else {
              dispatch({ type: 'SET_TREND_WINDOW_MODE', mode: 'weeks' })
              dispatch({ type: 'SET_TREND_WINDOW', window: picked })
            }
          }}
          options={WINDOW_OPTIONS}
        />
      </div>

      {/* Both collapse away entirely (no reserved space) outside PHASE mode. */}
      {trendWindowMode !== 'weeks' && (
        <>
          <PhaseAnchorLine
            mode={trendWindowMode}
            onChange={(mode) => dispatch({ type: 'SET_TREND_WINDOW_MODE', mode })}
            available={anchorAvailable}
          />
          {phaseExtra}
        </>
      )}
    </>
  )
}
