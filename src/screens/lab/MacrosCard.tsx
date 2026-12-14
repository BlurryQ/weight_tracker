import { useEffect, useRef, useState } from 'react'
import { weekCommencingLabel } from '../../lib/dates'
import { formatWeight, unitLabel } from '../../lib/format'
import {
  gramsAxisMax,
  macroShares,
  perLbToDisplay,
  phaseLabels,
  phaseRuns,
  proteinHeadline,
  roundedShares,
  weekLabelIndices,
  windowAverages,
  type MacroWeek,
} from '../../lib/macros'
import type { PhaseName } from '../../lib/math'
import type { Unit } from '../../store/types'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { WindowControls } from '../trends/windowControls'

// The Macros card: protein per lb/kg (headline), the weekly stacked split, the shared Trends
// window, and the window's averages. All numbers come from lib/macros; this only lays them out.

const MONO = '"IBM Plex Mono", monospace'
const COND = '"Barlow Condensed", sans-serif'

type SplitMode = 'g' | 'pct'

const SPLIT_OPTIONS: { value: SplitMode; label: string }[] = [
  { value: 'g', label: 'g' },
  { value: 'pct', label: '%' },
]

const PHASE_COLOR: Record<PhaseName, string> = {
  Cut: 'var(--cut)',
  Bulk: 'var(--bulk)',
  Maintain: 'var(--maintain)',
  Deload: 'var(--cut)',
}

/** Bottom to top — protein first, so the protein target tick lines up with its segment. */
const MACROS = [
  { key: 'proteinG', name: 'Protein', short: 'P', fill: 'var(--macro-protein)', text: 'var(--macro-protein-text)', share: 'protein' },
  { key: 'carbsG', name: 'Carbs', short: 'C', fill: 'var(--macro-carbs)', text: 'var(--macro-carbs-text)', share: 'carbs' },
  { key: 'fatG', name: 'Fat', short: 'F', fill: 'var(--macro-fat)', text: 'var(--macro-fat-text)', share: 'fat' },
] as const

const CHART_H = 140
const GUTTER = 34
/** A "dd/mm" week label at 8 px mono, plus breathing room. */
const WEEK_LABEL_PX = 30
/** Rough width of one condensed 10 px caps letter (with its tracking). */
const PHASE_CHAR_PX = 6.2

function cardLabel(text: string) {
  return (
    <span style={{ font: `600 9px/1 ${COND}`, letterSpacing: '0.2em', textTransform: 'uppercase', color: 'var(--text-dim)' }}>
      {text}
    </span>
  )
}

const ddmm = (monday: string) => weekCommencingLabel(monday).slice(3)

function tooltip(w: MacroWeek, mode: SplitMode): string {
  const p = w.proteinG as number
  const c = w.carbsG as number
  const f = w.fatG as number
  const head = `${weekCommencingLabel(w.monday)}: `
  if (mode === 'pct') {
    const s = roundedShares(macroShares(p, c, f))
    return `${head}P ${s.protein}% · C ${s.carbs}% · F ${s.fat}%`
  }
  const target = w.targetG == null ? '' : ` · target ${Math.round(w.targetG)} g protein`
  return `${head}P ${Math.round(p)} g · C ${Math.round(c)} g · F ${Math.round(f)} g${target}`
}

/** Tracks an element's rendered width — the phase labels and week labels need real pixels to
 * decide what fits. */
function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(fallback)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth || fallback)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth || fallback))
    ro.observe(el)
    return () => ro.disconnect()
  }, [fallback])
  return [ref, width] as const
}

export function MacrosCard({
  weeks,
  phases,
  unit,
  targetPerLb,
  windowNote,
  weekLabel,
}: {
  /** One per window slot, oldest first. */
  weeks: MacroWeek[]
  /** Phase in effect per slot (phaseAt().raw), same order. */
  phases: (PhaseName | null)[]
  unit: Unit
  targetPerLb: number
  /** Names the headline week relative to today ("this week so far" / "last week" / "WC dd/mm"). */
  weekLabel: (monday: string) => string
  windowNote: string
}) {
  const [mode, setMode] = useState<SplitMode>('g')
  const [selected, setSelected] = useState<string | null>(null)
  const [plotRef, plotW] = useWidth<HTMLDivElement>(250)

  const per = unit === 'kg' ? 'g/kg' : 'g/lb'
  const headline = proteinHeadline(weeks, targetPerLb)
  const averages = windowAverages(weeks)

  const n = weeks.length
  const slotPx = n ? plotW / n : plotW
  const barW = Math.max(3, Math.min(22, slotPx * 0.62))
  const inset = (slotPx - barW) / 2
  // "Slightly wider than the bar" — but never so wide that neighbouring ticks join into a line.
  const tickExtra = Math.max(1, Math.min(6, (slotPx - barW) * 0.5))
  const yMax = gramsAxisMax(weeks)
  const gridlines =
    mode === 'g'
      ? Array.from({ length: yMax / 250 }, (_, i) => ({ frac: ((i + 1) * 250) / yMax, label: `${(i + 1) * 250} g` }))
      : [
          { frac: 0.5, label: '50%' },
          { frac: 1, label: '100%' },
        ]
  const labelIdx = new Set(weekLabelIndices(n, WEEK_LABEL_PX / slotPx))
  const selectedWeek = weeks.find((w) => w.monday === selected && w.days > 0) ?? null

  return (
    <section style={{ marginTop: 14, padding: '14px 15px', borderRadius: 14, background: 'var(--surface)' }}>
      {/* 1a · protein headline */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
        {cardLabel(`Protein per ${unit === 'kg' ? 'kg' : 'lb'}`)}
        {headline && (
          <span
            style={{
              padding: '3px 8px',
              borderRadius: 999,
              background: `color-mix(in oklch, ${headline.onTarget ? 'var(--sign-good)' : 'var(--amber)'} 14%, transparent)`,
              font: `500 9px/1 ${MONO}`,
              color: headline.onTarget ? 'var(--sign-good)' : 'var(--amber)',
              whiteSpace: 'nowrap',
            }}
          >
            {headline.onTarget ? 'On target' : 'Below target'}
          </span>
        )}
      </div>

      {headline ? (
        <div style={{ marginTop: 8, display: 'flex', alignItems: 'flex-end', gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ font: `700 34px/1 ${COND}`, color: 'var(--text-primary)' }}>
              {perLbToDisplay(headline.perLb, unit).toFixed(2)}
              <span style={{ marginLeft: 4, font: `500 11px/1 ${MONO}`, color: 'var(--text-dim)' }}>{per}</span>
            </div>
            <div style={{ marginTop: 5, font: `500 10px/1.4 ${MONO}`, color: 'var(--text-dim)' }}>
              {weekLabel(headline.week.monday)} · {Math.round(headline.week.proteinDayG as number)} g/day at {formatWeight(headline.week.lbs, unit)}{' '}
              {unitLabel(unit)}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ font: `700 16px/1 ${COND}`, color: 'var(--text-secondary)' }}>
              {perLbToDisplay(headline.windowAvgPerLb, unit).toFixed(2)}
              <span style={{ marginLeft: 3, font: `500 9px/1 ${MONO}`, color: 'var(--text-dim)' }}>avg</span>
            </div>
            <div style={{ marginTop: 5, font: `500 10px/1.4 ${MONO}`, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
              {headline.hit}/{headline.n} weeks on target
            </div>
          </div>
        </div>
      ) : (
        <div style={{ marginTop: 8, font: `500 11px/1.6 ${MONO}`, color: 'var(--text-dim)' }}>
          No week in this window has both protein and a weigh-in yet.
        </div>
      )}

      {/* 1b · weekly split */}
      <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--divider)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          {cardLabel('Weekly split')}
          <div style={{ width: 84 }}>
            <SegmentedControl value={mode} onChange={setMode} options={SPLIT_OPTIONS} uppercase={false} />
          </div>
        </div>

        <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
          {MACROS.map((m) => (
            <span key={m.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, font: `500 9.5px/1 ${MONO}`, color: 'var(--text-muted)' }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: m.fill }} />
              {m.name}
            </span>
          ))}
          {mode === 'g' && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, font: `500 9.5px/1 ${MONO}`, color: 'var(--text-muted)' }}>
              <span style={{ width: 12, height: 2, background: 'var(--text-primary)' }} />
              Protein target
            </span>
          )}
        </div>

        {n === 0 ? (
          <div style={{ marginTop: 12, font: `500 11px/1.6 ${MONO}`, color: 'var(--text-dim)' }}>
            No macros synced in this window yet.
          </div>
        ) : (
          <>
            {/* plot */}
            <div style={{ position: 'relative', marginTop: 12, height: CHART_H, paddingLeft: GUTTER }}>
              {gridlines.map((g) => (
                <div
                  key={g.label}
                  style={{ position: 'absolute', left: 0, right: 0, bottom: `${g.frac * 100}%`, height: 0, borderTop: '1px solid var(--hairline-strong)' }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      left: 0,
                      top: 3,
                      font: `500 8px/1 ${MONO}`,
                      color: 'var(--text-disabled)',
                    }}
                  >
                    {g.label}
                  </span>
                </div>
              ))}
              <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, borderTop: '1px solid var(--chart-marker)' }} />

              <div ref={plotRef} style={{ position: 'relative', height: '100%', display: 'flex' }}>
                {weeks.map((w) => {
                  const has = w.days > 0
                  const p = w.proteinG ?? 0
                  const c = w.carbsG ?? 0
                  const f = w.fatG ?? 0
                  const shares = macroShares(p, c, f)
                  const heights =
                    mode === 'g'
                      ? [p / yMax, c / yMax, f / yMax]
                      : [shares.protein / 100, shares.carbs / 100, shares.fat / 100]
                  const tick = mode === 'g' && has && w.targetG != null ? Math.min(1, w.targetG / yMax) : null
                  const dim = selectedWeek != null && selectedWeek.monday !== w.monday
                  return (
                    <div
                      key={w.monday}
                      title={has ? tooltip(w, mode) : undefined}
                      onClick={has ? () => setSelected((s) => (s === w.monday ? null : w.monday)) : undefined}
                      style={{ position: 'relative', flex: 1, height: '100%', cursor: has ? 'pointer' : 'default' }}
                    >
                      {has && (
                        <div
                          style={{
                            position: 'absolute',
                            bottom: 0,
                            left: '50%',
                            width: barW,
                            height: '100%',
                            transform: 'translateX(-50%)',
                            display: 'flex',
                            flexDirection: 'column-reverse',
                            opacity: dim ? 0.4 : 1,
                          }}
                        >
                          {MACROS.map((m, i) => (
                            <div key={m.key} style={{ height: `${heights[i] * 100}%`, background: m.fill }} />
                          ))}
                        </div>
                      )}
                      {tick != null && (
                        <div
                          style={{
                            position: 'absolute',
                            left: '50%',
                            bottom: `${tick * 100}%`,
                            width: barW + tickExtra,
                            height: 2,
                            transform: 'translate(-50%, 50%)',
                            background: 'var(--text-primary)',
                            opacity: dim ? 0.4 : 1,
                          }}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
            </div>

            {/* phase strip, phase names, week labels — aligned to the plot's slots */}
            <div style={{ marginLeft: GUTTER }}>
              <div style={{ marginTop: 3, display: 'flex', height: 4 }}>
                {weeks.map((w, i) => (
                  <div key={w.monday} style={{ flex: 1, display: 'flex', justifyContent: 'center' }}>
                    {w.days > 0 && phases[i] && <div style={{ width: barW, height: 4, background: PHASE_COLOR[phases[i] as PhaseName] }} />}
                  </div>
                ))}
              </div>

              <div style={{ position: 'relative', marginTop: 4, height: 10 }}>
                {phaseLabels(phaseRuns(phases), slotPx, inset, PHASE_CHAR_PX).map((label) => {
                  return (
                    <span
                      key={label.start}
                      style={{
                        position: 'absolute',
                        left: `calc(${(label.start / n) * 100}% + ${inset}px)`,
                        top: 0,
                        font: `600 10px/1 ${COND}`,
                        letterSpacing: '0.06em',
                        textTransform: 'uppercase',
                        color: PHASE_COLOR[label.name],
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {label.text}
                    </span>
                  )
                })}
              </div>

              <div style={{ position: 'relative', marginTop: 4, height: 9 }}>
                {weeks.map((w, i) =>
                  labelIdx.has(i) ? (
                    <span
                      key={w.monday}
                      style={{
                        position: 'absolute',
                        left: `${((i + 0.5) / n) * 100}%`,
                        transform: 'translateX(-50%)',
                        font: `500 8px/1 ${MONO}`,
                        color: 'var(--text-dim)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {ddmm(w.monday)}
                    </span>
                  ) : null,
                )}
              </div>
            </div>

            {selectedWeek && (
              <div style={{ marginTop: 8, font: `500 9.5px/1.5 ${MONO}`, color: 'var(--text-secondary)' }}>
                {tooltip(selectedWeek, mode)}
              </div>
            )}
          </>
        )}
      </div>

      {/* 1c · window — the same controls as Trends' weight view, sharing its state */}
      <WindowControls />
      <div
        style={{
          marginTop: 8,
          font: `500 10px/1.4 ${MONO}`,
          color: 'var(--text-dim)',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {windowNote} · shared with Trends
      </div>

      {/* 1d · averages over the window's bars */}
      {averages && (
        <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--divider)', display: 'flex', gap: 8 }}>
          {MACROS.map((m) => {
            const g = Math.round(averages[m.key])
            const pct = roundedShares(averages.shares)[m.share]
            return (
              <div key={m.key} style={{ flex: 1 }}>
                <div style={{ font: `600 9px/1 ${COND}`, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--text-dim)' }}>
                  {m.name}
                </div>
                <div style={{ marginTop: 6, font: `700 22px/1 ${COND}`, color: m.text }}>{mode === 'g' ? `${g} g` : `${pct}%`}</div>
                <div style={{ marginTop: 4, font: `500 9px/1.3 ${MONO}`, color: 'var(--text-dim)' }}>
                  {mode === 'g' ? `${pct}% of macro cal` : `${g} g/day`}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
