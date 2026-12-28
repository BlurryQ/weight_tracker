import { useState } from 'react'
import { dayLabel } from '../../lib/dates'
import type { DataCheckFlag } from '../../lib/macros'

// Days where the logged calories and the macros disagree by more than 250 cal (usually a food
// logged with calories but missing macros, or vice versa). Read-only: no dismiss, no persistence —
// a flag just leaves once the window moves past its day.

const MONO = '"IBM Plex Mono", monospace'
const COND = '"Barlow Condensed", sans-serif'

const COLLAPSED = 3

const thousands = (n: number) => Math.round(n).toLocaleString('en-GB')

export function DataCheckCard({ flags }: { flags: DataCheckFlag[] }) {
  const [showAll, setShowAll] = useState(false)
  const shown = showAll ? flags : flags.slice(0, COLLAPSED)

  return (
    <section style={{ marginTop: 14, padding: '14px 15px', borderRadius: 14, background: 'var(--surface)' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 }}>
        <span style={{ font: `600 9px/1 ${COND}`, letterSpacing: '0.2em', textTransform: 'uppercase', color: 'var(--text-dim)' }}>
          Data check
        </span>
        <span style={{ font: `500 10px/1 ${MONO}`, color: flags.length ? 'var(--amber)' : 'var(--text-dim)' }}>
          {flags.length
            ? `${flags.length} ${flags.length === 1 ? 'day' : 'days'} over 250 cal apart`
            : 'gaps over 250 cal'}
        </span>
      </div>

      {flags.length === 0 ? (
        <div style={{ marginTop: 10, font: `500 11px/1.6 ${MONO}`, color: 'var(--text-dim)' }}>
          Nothing flagged in this range.
        </div>
      ) : (
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 9 }}>
          {shown.map((f) => (
            <div key={f.date} style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
              <span
                style={{
                  flex: 'none',
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  marginTop: 5,
                  background: 'var(--amber)',
                }}
              />
              <div style={{ minWidth: 0 }}>
                <div style={{ font: `600 11px/1.3 ${MONO}`, color: 'var(--text-secondary)' }}>{dayLabel(f.date)}</div>
                <div style={{ font: `500 10px/1.5 ${MONO}`, color: 'var(--text-dim)' }}>
                  Logged {thousands(f.kcal)} cal · macros say {thousands(f.macroKcal)} ({thousands(f.apart)} apart)
                </div>
              </div>
            </div>
          ))}
          {flags.length > COLLAPSED && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              style={{
                alignSelf: 'flex-start',
                cursor: 'pointer',
                font: `500 10px/1.6 ${MONO}`,
                color: 'var(--accent-text)',
              }}
            >
              {showAll ? `Show newest ${COLLAPSED}` : `Show all ${flags.length}`}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
