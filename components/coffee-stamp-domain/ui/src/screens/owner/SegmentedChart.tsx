import { useId, useState } from "react"
import type { Json } from "@/lib/api"
import { cn } from "@/lib/utils"
import { Muted } from "./Panel"
import { euro, num } from "./util"

export type ChartMode = "stacked" | "grouped" | "line" | "percent"
export type SeriesKey = "memberFull" | "memberDiscounted" | "memberFree" | "guest"

interface SeriesDef {
  key: SeriesKey
  label: string
  short: string
  color: string
  tint: string
}

export const SERIES: SeriesDef[] = [
  { key: "memberFull", label: "Signed-in (full price)", short: "Member", color: "#10b981", tint: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30" },
  { key: "memberDiscounted", label: "Signed-in (discounted)", short: "Discounted", color: "#0ea5e9", tint: "bg-sky-500/15 text-sky-800 dark:text-sky-300 border-sky-500/30" },
  { key: "memberFree", label: "Free coffee redeemed", short: "Free coffee", color: "#8b5cf6", tint: "bg-violet-500/15 text-violet-800 dark:text-violet-300 border-violet-500/30" },
  { key: "guest", label: "Walk-in guest", short: "Guest", color: "#f59e0b", tint: "bg-amber-500/15 text-amber-900 dark:text-amber-300 border-amber-500/30" },
]

export interface ChartPoint {
  key: string
  label: string
  title: string
  closed?: boolean
  values: Record<SeriesKey, number>
  discounts: Record<SeriesKey, number>
  total: number
}

function niceScale(max: number, whole?: boolean) {
  if (!(max > 0)) return { top: 4, step: 1 }
  const raw = max / 4
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  let step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag
  if (whole) step = Math.max(1, Math.ceil(step))
  return { top: Math.ceil(max / step) * step, step }
}

export function extractSeriesPoints(
  rows: Json[],
  metric: "orders" | "coffees" | "revenue",
  labeler: (r: Json) => { key: string; label: string; title: string; closed?: boolean },
): ChartPoint[] {
  return rows.map((r) => {
    const meta = labeler(r)
    const seg = r.segments as Record<string, Json> | undefined
    const pick = (k: SeriesKey): number => {
      if (!seg || !seg[k]) return 0
      if (metric === "revenue") return num(seg[k].revenueCents) / 100
      if (metric === "coffees") return num(seg[k].coffees)
      return num(seg[k].orders)
    }
    const pickDisc = (k: SeriesKey): number => (seg && seg[k] ? num(seg[k].discountCents) : 0)

    const values: Record<SeriesKey, number> = seg
      ? {
          memberFull: pick("memberFull"),
          memberDiscounted: pick("memberDiscounted"),
          memberFree: pick("memberFree"),
          guest: pick("guest"),
        }
      : {
          memberFull: 0,
          memberDiscounted: 0,
          memberFree: 0,
          guest: metric === "revenue" ? num(r.revenueCents) / 100 : metric === "coffees" ? num(r.coffees) : num(r.orders),
        }

    const discounts: Record<SeriesKey, number> = {
      memberFull: pickDisc("memberFull"),
      memberDiscounted: pickDisc("memberDiscounted"),
      memberFree: pickDisc("memberFree"),
      guest: pickDisc("guest"),
    }

    const total = values.memberFull + values.memberDiscounted + values.memberFree + values.guest
    return { ...meta, values, discounts, total }
  })
}

export function SegmentedChart({
  points,
  mode,
  metric,
  caption,
  height = 360,
}: {
  points: ChartPoint[]
  mode: ChartMode
  metric: "orders" | "coffees" | "revenue"
  caption?: string
  height?: number
}) {
  const gid = useId().replace(/:/g, "")
  const [hidden, setHidden] = useState<Record<SeriesKey, boolean>>({
    memberFull: false,
    memberDiscounted: false,
    memberFree: false,
    guest: false,
  })
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  if (!points.length) return <Muted>No data to show.</Muted>

  const activeSeries = SERIES.filter((s) => !hidden[s.key])
  const isMoney = metric === "revenue"
  const fmt = (v: number) => (isMoney ? "€" + (v >= 100 ? Math.round(v) : v.toFixed(2).replace(/\.00$/, "")) : String(Math.round(v)))
  const fmtAxis = (v: number) => (mode === "percent" ? `${Math.round(v)}%` : isMoney ? "€" + Math.round(v) : String(Math.round(v)))

  const seriesTotals: Record<SeriesKey, number> = {
    memberFull: points.reduce((a, p) => a + p.values.memberFull, 0),
    memberDiscounted: points.reduce((a, p) => a + p.values.memberDiscounted, 0),
    memberFree: points.reduce((a, p) => a + p.values.memberFree, 0),
    guest: points.reduce((a, p) => a + p.values.guest, 0),
  }

  const W = 1000
  const H = height
  const L = 58
  const R = 16
  const T = 26
  const B = caption ? 54 : 38
  const pw = W - L - R
  const ph = H - T - B
  const slot = pw / points.length
  const every = points.length > 16 ? Math.ceil(points.length / 15) : 1

  const maxVal =
    mode === "percent"
      ? 100
      : mode === "stacked"
        ? Math.max(
            0,
            ...points.map((p) => activeSeries.reduce((a, s) => a + p.values[s.key], 0)),
          )
        : Math.max(
            0,
            ...points.flatMap((p) => activeSeries.map((s) => p.values[s.key])),
          )

  const sc = mode === "percent" ? { top: 100, step: 25 } : niceScale(maxVal, !isMoney)
  const y = (v: number) => T + ph - (v / sc.top) * ph
  const grid: number[] = []
  for (let v = 0; v <= sc.top + 1e-9; v += sc.step) grid.push(v)

  const toggle = (k: SeriesKey) => {
    setHidden((prev) => {
      const next = { ...prev, [k]: !prev[k] }
      // Never hide all 4 at once
      if (SERIES.every((s) => next[s.key])) return prev
      return next
    })
  }

  const hovered = hoverIdx !== null ? points[hoverIdx] : null

  return (
    <div className="relative flex flex-col gap-3">
      {/* Interactive Legend */}
      <div className="flex flex-wrap items-center gap-2">
        {SERIES.map((s) => {
          const isOff = hidden[s.key]
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => toggle(s.key)}
              aria-pressed={!isOff}
              className={cn(
                "flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-bold transition-all",
                isOff ? "border-border bg-muted/40 text-muted-foreground line-through opacity-55" : s.tint,
              )}
            >
              <span className="size-2.5 rounded-full" style={{ background: s.color }} />
              <span>{s.label}</span>
              <span className="font-extrabold tabular-nums opacity-85">({fmt(seriesTotals[s.key])})</span>
            </button>
          )
        })}
      </div>

      {/* Chart SVG + Floating Tooltip */}
      <div className="relative" onMouseLeave={() => setHoverIdx(null)}>
        <svg className="chart block h-auto w-full select-none" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Segmented ${mode} chart`}>
          <defs>
            {SERIES.map((s) => (
              <linearGradient key={s.key} id={`area-${gid}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.color} stopOpacity="0.22" />
                <stop offset="100%" stopColor={s.color} stopOpacity="0.01" />
              </linearGradient>
            ))}
          </defs>

          {/* Gridlines */}
          {grid.map((v) => (
            <g key={v}>
              <line className="stroke-border" strokeDasharray={v === 0 ? undefined : "3 4"} x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
              <text className="fill-muted-foreground text-[12px]" x={L - 8} y={y(v) + 4} textAnchor="end">
                {fmtAxis(v)}
              </text>
            </g>
          ))}

          {/* Closed-hour bands + hover column highlight */}
          {points.map((p, i) => (
            <g key={`bg-${p.key}`}>
              {p.closed && <rect className="fill-foreground/5" x={L + i * slot} y={T} width={slot} height={ph} />}
              {hoverIdx === i && <rect className="fill-primary/8" x={L + i * slot} y={T} width={slot} height={ph} rx={4} />}
            </g>
          ))}

          {/* STACKED or 100% MIX BARS */}
          {(mode === "stacked" || mode === "percent") &&
            points.map((p, i) => {
              const bw = Math.min(54, slot * 0.66)
              const x = L + i * slot + (slot - bw) / 2
              const sum = activeSeries.reduce((a, s) => a + p.values[s.key], 0)
              let acc = 0
              return (
                <g key={`st-${p.key}`} className="bar">
                  {sum > 0 &&
                    activeSeries.map((s) => {
                      const raw = p.values[s.key]
                      if (raw <= 0) return null
                      const val = mode === "percent" ? (raw / sum) * 100 : raw
                      const yBottom = y(acc)
                      acc += val
                      const yTop = y(acc)
                      const h = Math.max(1, yBottom - yTop)
                      return (
                        <rect
                          key={s.key}
                          x={x}
                          y={yTop}
                          width={bw}
                          height={h}
                          rx={2}
                          fill={s.color}
                          opacity={p.closed ? 0.55 : 0.92}
                        />
                      )
                    })}
                  {mode === "stacked" && sum > 0 && (
                    <text className="fill-foreground text-[12px] font-bold" x={x + bw / 2} y={y(sum) - 6} textAnchor="middle">
                      {fmt(sum)}
                    </text>
                  )}
                </g>
              )
            })}

          {/* GROUPED BARS */}
          {mode === "grouped" &&
            points.map((p, i) => {
              const groupW = Math.min(68, slot * 0.78)
              const gap = 2
              const count = Math.max(1, activeSeries.length)
              const bw = Math.max(4, (groupW - gap * (count - 1)) / count)
              const startX = L + i * slot + (slot - groupW) / 2
              return (
                <g key={`grp-${p.key}`}>
                  {activeSeries.map((s, si) => {
                    const v = p.values[s.key]
                    if (v <= 0) return null
                    const yy = y(v)
                    return (
                      <rect
                        key={s.key}
                        x={startX + si * (bw + gap)}
                        y={yy}
                        width={bw}
                        height={Math.max(1, T + ph - yy)}
                        rx={3}
                        fill={s.color}
                        opacity={p.closed ? 0.55 : 0.94}
                      />
                    )
                  })}
                </g>
              )
            })}

          {/* MULTI-SERIES LINE + AREA CHART */}
          {mode === "line" &&
            activeSeries.map((s) => {
              const coords = points.map((p, i) => ({
                x: L + i * slot + slot / 2,
                y: y(p.values[s.key]),
                v: p.values[s.key],
              }))
              if (coords.length === 0) return null
              const linePath = coords.map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ")
              const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(T + ph).toFixed(1)} L${coords[0].x.toFixed(1)},${(T + ph).toFixed(1)} Z`
              return (
                <g key={`ln-${s.key}`}>
                  <path d={areaPath} fill={`url(#area-${gid}-${s.key})`} />
                  <path d={linePath} fill="none" stroke={s.color} strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round" />
                  {coords.map((c, ci) => (
                    <circle
                      key={ci}
                      cx={c.x}
                      cy={c.y}
                      r={hoverIdx === ci ? 5.5 : 3.5}
                      fill="#fff"
                      stroke={s.color}
                      strokeWidth={2.5}
                    />
                  ))}
                </g>
              )
            })}

          {/* X-axis labels + invisible hover hit-targets */}
          {points.map((p, i) => {
            const cx = L + i * slot + slot / 2
            return (
              <g key={`x-${p.key}`}>
                {i % every === 0 && (
                  <text className="fill-muted-foreground text-[12px]" x={cx} y={H - B + 20} textAnchor="middle">
                    {p.label}
                  </text>
                )}
                <rect
                  x={L + i * slot}
                  y={T}
                  width={slot}
                  height={ph + 24}
                  fill="transparent"
                  className="cursor-crosshair"
                  onMouseEnter={() => setHoverIdx(i)}
                />
              </g>
            )
          })}

          {caption && (
            <text className="fill-muted-foreground text-[12px]" x={L + pw / 2} y={H - 6} textAnchor="middle">
              {caption}
            </text>
          )}
        </svg>

        {/* Rich Hover Tooltip */}
        {hovered && hoverIdx !== null && (
          <div
            className="pointer-events-none absolute top-2 z-10 min-w-[230px] rounded-2xl border bg-card/95 p-3.5 text-xs shadow-xl backdrop-blur"
            style={{
              left: hoverIdx > points.length * 0.62 ? undefined : `${Math.min(72, ((hoverIdx + 0.5) / points.length) * 100)}%`,
              right: hoverIdx > points.length * 0.62 ? `${Math.min(72, ((points.length - hoverIdx - 0.5) / points.length) * 100)}%` : undefined,
            }}
          >
            <div className="mb-2 flex items-center justify-between border-b pb-1.5 font-extrabold text-foreground">
              <span>{hovered.title}</span>
              <span className="text-primary tabular-nums">{fmt(hovered.total)}</span>
            </div>
            <div className="flex flex-col gap-1">
              {activeSeries.map((s) => {
                const v = hovered.values[s.key]
                const pct = hovered.total > 0 ? Math.round((v / hovered.total) * 100) : 0
                const disc = hovered.discounts[s.key]
                return (
                  <div key={s.key} className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                      <span className="size-2 rounded-full" style={{ background: s.color }} />
                      {s.short}
                    </span>
                    <span className="font-bold tabular-nums">
                      {fmt(v)} <span className="font-normal text-muted-foreground">({pct}%)</span>
                      {disc > 0 && <span className="ml-1 text-rose-700">−{euro(disc)}</span>}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
