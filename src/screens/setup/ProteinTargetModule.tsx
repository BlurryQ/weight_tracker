import { formatWeight, unitLabel } from '../../lib/format'
import {
  atProteinFloor,
  belowRangeFlag,
  formatTargetRate,
  PROTEIN_RANGES,
  rangeInUnit,
  rangeRowFor,
  rangeStatus,
  stepProteinTarget,
  suggestionOrder,
  type RangeRow,
  type RangeStatus,
} from '../../lib/macros'
import { weeklyAverages } from '../../lib/math'
import { useApp } from '../../store/AppContext'
import { Stepper } from '../../components/ui/Stepper'

// The protein target: a comparison line for the Lab's Macros page, copied into MFP by hand (MFP
// owns targets; the app only analyses). Self-contained on purpose — when Macros graduates from the
// Lab this whole block moves onto the Setup screen directly below "Weekly target" as one line.

const MONO = '"IBM Plex Mono", monospace'
const COND = '"Barlow Condensed", sans-serif'

const PHASE_COLOR: Record<RangeRow, string> = {
  Cut: 'var(--cut)',
  Bulk: 'var(--bulk)',
  Maintain: 'var(--maintain)',
}

const STATUS_TEXT: Record<RangeStatus, string> = { in: 'in range', below: 'below', above: 'above' }

/** Current row: green in range, amber below, neutral above. Other rows: always neutral. */
function statusColor(status: RangeStatus, current: boolean): string {
  if (!current || status === 'above') return 'var(--text-muted)'
  return status === 'in' ? 'var(--sign-good)' : 'var(--amber)'
}

function sectionLabel(text: string) {
  return (
    <div
      style={{
        font: `600 9.5px/1 ${COND}`,
        letterSpacing: '0.2em',
        textTransform: 'uppercase',
        color: 'var(--text-dim)',
      }}
    >
      {text}
    </div>
  )
}

function Badge({ text, color }: { text: string; color: string }) {
  return (
    <span
      style={{
        padding: '3px 7px',
        borderRadius: 999,
        background: `color-mix(in oklch, ${color} 14%, transparent)`,
        font: `500 9px/1 ${MONO}`,
        color,
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </span>
  )
}

export function ProteinTargetModule() {
  const { state, dispatch } = useApp()
  const { proteinTargetPerLb: target, unit, phase, entries } = state
  const per = unit === 'kg' ? 'g/kg' : 'g/lb'

  const weekly = weeklyAverages(entries)
  const latestLbs = weekly.length ? weekly[weekly.length - 1].lbs : null
  const grams = (perLb: number) => (latestLbs == null ? null : Math.round(perLb * latestLbs))

  const atFloor = atProteinFloor(target)
  const currentRow = rangeRowFor(phase)
  const flag = belowRangeFlag(target, phase)
  const targetGrams = grams(target)

  return (
    <div style={{ padding: '14px 15px', borderRadius: 14, background: 'var(--surface)' }}>
      {sectionLabel('Protein target')}
      <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 12 }}>
        <span className="accent-el" style={{ font: `700 25px/1 ${COND}`, color: 'var(--accent)' }}>
          {formatTargetRate(target, unit)} {per}
          {targetGrams != null && (
            <span style={{ font: `500 11px/1 ${MONO}`, color: 'var(--text-muted)' }}> · {targetGrams} g/day</span>
          )}
        </span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          <Stepper
            size={44}
            disabled={atFloor ? 'down' : null}
            onDecrement={() => dispatch({ type: 'SET_PROTEIN_TARGET', value: stepProteinTarget(target, unit, -1) })}
            onIncrement={() => dispatch({ type: 'SET_PROTEIN_TARGET', value: stepProteinTarget(target, unit, 1) })}
          />
        </div>
      </div>
      <div style={{ marginTop: 8, font: `500 10px/1.5 ${MONO}`, color: 'var(--text-dim)' }}>
        {atFloor
          ? unit === 'kg'
            ? 'At the 1.54 g/kg (0.70 g/lb) floor — it can’t go lower.'
            : 'At the 0.70 g/lb floor — it can’t go lower.'
          : 'Never below 0.70 g/lb (1.54 g/kg). No upper limit.'}
      </div>

      <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--divider)' }}>
        <div style={{ font: `600 9px/1 ${COND}`, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--text-dim)' }}>
          Suggested by phase{latestLbs != null && ` · at ${formatWeight(latestLbs, unit)} ${unitLabel(unit)}`}
        </div>

        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {suggestionOrder(phase).map((row) => {
            const current = row === currentRow
            const status = rangeStatus(target, row)
            const r = rangeInUnit(row, unit)
            const lo = grams(PROTEIN_RANGES[row].lo)
            const hi = grams(PROTEIN_RANGES[row].hi)
            return (
              <div
                key={row}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '62px 1fr auto',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 9px',
                  borderRadius: 10,
                  // The card is already var(--surface); the current row lifts one step to stand out.
                  background: current ? 'var(--raised)' : 'transparent',
                }}
              >
                <span
                  style={{
                    font: `700 11px/1 ${COND}`,
                    letterSpacing: '0.1em',
                    textTransform: 'uppercase',
                    color: PHASE_COLOR[row],
                    opacity: current ? 1 : 0.7,
                  }}
                >
                  {row}
                </span>
                <span style={{ font: `500 10px/1.4 ${MONO}`, color: current ? 'var(--text-secondary)' : 'var(--text-dim)' }}>
                  {r.lo.toFixed(1)}–{r.hi.toFixed(1)} {per}
                  {lo != null && hi != null && (
                    <span style={{ display: 'block', font: `500 9px/1.4 ${MONO}`, color: current ? 'var(--text-muted)' : 'var(--text-dim)' }}>
                      {lo}–{hi} g/day
                    </span>
                  )}
                </span>
                <Badge
                  text={current ? `now · ${STATUS_TEXT[status]}` : STATUS_TEXT[status]}
                  color={statusColor(status, current)}
                />
              </div>
            )
          })}
        </div>

        {flag && (
          <div
            style={{
              marginTop: 10,
              padding: '10px 11px',
              borderRadius: 10,
              border: '1px solid color-mix(in oklch, var(--amber) 45%, transparent)',
              background: 'color-mix(in oklch, var(--amber) 8%, transparent)',
            }}
          >
            <div style={{ font: `500 10px/1.55 ${MONO}`, color: 'var(--text-secondary)' }}>
              Your target ({formatTargetRate(target, unit)} {per}) is below the {flag.row} range.{' '}
              {flag.row === 'Cut'
                ? 'In a deficit, more protein helps hold on to muscle.'
                : 'Below this, you may be leaving muscle gain on the table.'}{' '}
              Update it here and in MFP?
            </div>
            <button
              type="button"
              onClick={() => dispatch({ type: 'SET_PROTEIN_TARGET', value: flag.bottom })}
              style={{
                marginTop: 8,
                cursor: 'pointer',
                padding: '7px 12px',
                borderRadius: 999,
                background: 'var(--amber)',
                color: 'var(--on-accent)',
                font: `600 10px/1 ${MONO}`,
              }}
            >
              Use {formatTargetRate(flag.bottom, unit)} {per}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
