import { useCallback, useEffect, useId, useState } from "react"
import { BarChart3, RefreshCw, RotateCcw } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import type { Json } from "@/lib/api"
import { cn } from "@/lib/utils"
import { Bar, Muted, Panel, StatTile } from "./Panel"
import { Segmented } from "./Segmented"
import { extractSeriesPoints, SegmentedChart, type ChartMode } from "./SegmentedChart"
import { euro, num, pad2, plural, type Req } from "./util"

interface Filters {
  days: number
  drink: string
  items: string
  who: string
}
const DEFAULT: Filters = { days: 7, drink: "", items: "", who: "all" }
const FALLBACK_DRINKS = ["Oat Flat White", "Double Espresso", "Iced Caramel Latte", "Pour-Over Single Origin", "Ceremonial Matcha"]

const hourRange = (h: number) => `${pad2(h)}:00–${pad2((h + 1) % 24)}:00`
const mmss = (secs: unknown) => {
  const s = Math.max(0, Math.round(num(secs)))
  return `${Math.floor(s / 60)}:${pad2(s % 60)}`
}

interface Metric {
  title: string
  val: (h: Json) => number
  fmt: (v: number) => string
  axis?: (v: number) => string
  int?: boolean
  steps?: number[]
}
const METRICS: Record<string, Metric> = {
  orders: { title: "Orders by hour", val: (h) => num(h.orders), fmt: (v) => String(Math.round(v)), int: true },
  coffees: { title: "Coffees by hour", val: (h) => num(h.coffees), fmt: (v) => String(Math.round(v)), int: true },
  revenue: {
    title: "Revenue by hour",
    val: (h) => num(h.revenueCents) / 100,
    fmt: (v) => "€" + (v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")),
    axis: (v) => "€" + Math.round(v),
  },
  wait: { title: "Average wait by hour", val: (h) => num(h.avgWaitSecs), fmt: mmss, axis: mmss, steps: [15, 30, 60, 120, 180, 300, 600, 900] },
}

// `whole`: counts never get fractional gridlines (a max of 1 would otherwise label 0.25 steps as 0 0 1 1 1).
function niceScale(max: number, steps?: number[], whole?: boolean) {
  if (!(max > 0)) return { top: 4, step: 1 }
  let step: number
  if (steps) step = steps.find((s) => max / s <= 4) || steps[steps.length - 1]
  else {
    const raw = max / 4
    const mag = Math.pow(10, Math.floor(Math.log10(raw)))
    step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag
    if (whole) step = Math.max(1, Math.ceil(step))
  }
  return { top: Math.ceil(max / step) * step, step }
}

function HourChart({ d, metric }: { d: Json; metric: string }) {
  const gid = useId().replace(/:/g, "")
  const m = METRICS[metric]
  const hours: Json[] = d.byHour || []
  if (!hours.length) return <Muted>No hours to show.</Muted>
  const W = 1000, H = 372, L = 58, R = 14, T = 26, B = 52
  const pw = W - L - R
  const ph = H - T - B
  const vals = hours.map(m.val)
  const max = Math.max(...vals)
  const sc = niceScale(max, m.steps, m.int)
  const slot = pw / hours.length
  const bw = Math.min(64, slot * 0.66)
  const y = (v: number) => T + ph - (v / sc.top) * ph
  const open = d.openHour == null ? -1 : num(d.openHour)
  const close = d.closeHour == null ? 99 : num(d.closeHour)
  const peakIdx = max > 0 ? vals.indexOf(max) : -1
  const grid: number[] = []
  for (let v = 0; v <= sc.top + 1e-9; v += sc.step) grid.push(v)

  return (
    <svg className="chart block h-auto w-full" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${m.title}, one bar per hour`}>
      <defs>
        <linearGradient id={`bar${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="oklch(0.7 0.13 60)" />
          <stop offset="1" stopColor="oklch(0.5 0.1 50)" />
        </linearGradient>
        <linearGradient id={`peak${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="oklch(0.82 0.14 75)" />
          <stop offset="1" stopColor="oklch(0.66 0.14 60)" />
        </linearGradient>
      </defs>
      {grid.map((v) => (
        <g key={v}>
          <line className="grid stroke-border" x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
          <text className="axis fill-muted-foreground text-[12.5px]" x={L - 8} y={y(v) + 4} textAnchor="end">
            {(m.axis || m.fmt)(v)}
          </text>
        </g>
      ))}
      {hours.map((h, i) => {
        const hr = num(h.hour)
        const x = L + i * slot + (slot - bw) / 2
        const v = vals[i]
        const yy = y(v)
        const closed = hr < open || hr >= close
        const peak = i === peakIdx
        const tip = `${hourRange(hr)}: ${plural(num(h.orders), "order")}, ${plural(num(h.coffees), "coffee")}, ${euro(h.revenueCents)}${h.avgWaitSecs == null ? "" : ", wait " + mmss(h.avgWaitSecs)}`
        return (
          <g key={hr}>
            {closed && <rect className="closed fill-foreground/5" x={L + i * slot} y={T} width={slot} height={ph} />}
            {v > 0 && (
              <>
                <rect
                  className={cn("bar", peak && "peak", closed && "out")}
                  data-hour={hr}
                  x={x}
                  y={yy}
                  width={bw}
                  height={T + ph - yy}
                  rx={6}
                  fill={`url(#${peak ? "peak" : "bar"}${gid})`}
                  opacity={closed ? 0.5 : 1}
                  stroke={peak ? "oklch(0.3 0.04 55 / 0.35)" : undefined}
                  strokeWidth={peak ? 1.5 : undefined}
                >
                  <title>{tip}</title>
                </rect>
                <text className={cn("val fill-foreground text-[13px] font-bold", peak && "peak fill-primary text-[15px] font-black")} x={x + bw / 2} y={yy - 7} textAnchor="middle">
                  {m.fmt(v)}
                </text>
              </>
            )}
            <text className={cn("axis fill-muted-foreground text-[12.5px]", peak && "fill-primary font-extrabold")} x={x + bw / 2} y={H - B + 20} textAnchor="middle">
              {pad2(hr)}
            </text>
          </g>
        )
      })}
      <text className="axis fill-muted-foreground text-[12.5px]" x={L + pw / 2} y={H - 6} textAnchor="middle">
        hour of day{open >= 0 ? ` · open ${pad2(open)}:00–${pad2(close)}:00` : ""}
      </text>
    </svg>
  )
}

function Heatmap({ hm }: { hm: Json }) {
  const hrs: number[] = hm.hours || []
  const wds: string[] = hm.weekdays || []
  const cells: number[][] = hm.cells || []
  if (!hrs.length || !wds.length) return <Muted>No data.</Muted>
  let max = 0
  let peak = [-1, -1]
  cells.forEach((row, wi) =>
    row.forEach((v, hi) => {
      if (num(v) > max) {
        max = num(v)
        peak = [wi, hi]
      }
    }),
  )
  const dense = hrs.length > 14
  return (
    <>
      <div className={cn("hm grid items-stretch gap-1", dense && "dense")} style={{ gridTemplateColumns: `48px repeat(${hrs.length}, minmax(0,1fr))` }}>
        <div />
        {hrs.map((h) => (
          <div key={h} className="hm-h pt-0.5 pb-1 text-center text-xs text-muted-foreground tabular-nums">
            {pad2(num(h))}
          </div>
        ))}
        {wds.map((wd, wi) => (
          <div key={wd} className="contents">
            <div className="hm-w flex items-center text-[13px] font-bold text-muted-foreground">{wd}</div>
            {hrs.map((h, hi) => {
              const v = num((cells[wi] || [])[hi])
              const t = max ? v / max : 0
              const isPeak = wi === peak[0] && hi === peak[1] && v > 0
              return (
                <div
                  key={h}
                  className={cn(
                    "hm-cell flex h-9.5 items-center justify-center rounded-lg bg-muted text-[13px] font-bold text-muted-foreground tabular-nums",
                    dense && "text-[11px]",
                    isPeak && "peak outline-2 -outline-offset-1 outline-foreground",
                  )}
                  data-wd={wd}
                  data-hour={num(h)}
                  style={v ? { background: `color-mix(in oklab, var(--primary) ${Math.round((0.12 + 0.88 * t) * 100)}%, transparent)`, color: t > 0.55 ? "var(--primary-foreground)" : "var(--foreground)" } : undefined}
                  title={`${wd} ${hourRange(num(h))}: ${plural(v, "order")}`}
                >
                  {v || ""}
                </div>
              )
            })}
          </div>
        ))}
      </div>
      <div className="legend mt-3 flex items-center gap-2.5 text-xs text-muted-foreground">
        <span>fewer orders</span>
        <span className="ramp h-2.5 w-50 rounded-full bg-gradient-to-r from-primary/10 to-primary" />
        <span>more (busiest slot: {max})</span>
      </div>
    </>
  )
}

function Hist({ rows, label, valueKey, total, labelWidth = 96 }: { rows: Json[]; label: (r: Json) => React.ReactNode; valueKey: string; total?: number; labelWidth?: number }) {
  if (!rows.length) return <Muted>No data.</Muted>
  const max = Math.max(1, ...rows.map((r) => num(r[valueKey])))
  return (
    <>
      {rows.map((r, i) => {
        const v = num(r[valueKey])
        return (
          <div key={i} className="hist-row mb-2.5 grid items-center gap-3 text-sm" style={{ gridTemplateColumns: `${labelWidth}px 1fr 92px` }}>
            <span>{label(r)}</span>
            <div className="h-4 overflow-hidden rounded-full bg-muted">
              <div className="bar-fill h-full rounded-full bg-gradient-to-r from-chart-2 to-chart-3 transition-[width] duration-500" style={{ width: `${Math.round((v / max) * 100)}%` }} />
            </div>
            <span className="n text-right tabular-nums">
              <b className="text-primary">{v}</b> <Muted>{total ? Math.round((v / total) * 100) + "%" : ""}</Muted>
            </span>
          </div>
        )
      })}
    </>
  )
}

const selectClass =
  "h-9 min-w-40 rounded-xl border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"

export default function Trends({ req }: { req: Req }) {
  const [f, setF] = useState<Filters>(DEFAULT)
  const [metric, setMetric] = useState("orders")
  const [hourMode, setHourMode] = useState<ChartMode>("stacked")
  const [dayMode, setDayMode] = useState<ChartMode>("line")
  const [dayMetric, setDayMetric] = useState<"orders" | "revenue">("orders")
  const [trend, setTrend] = useState<Json | null>(null)
  const [failure, setFailure] = useState("")
  const [loaded, setLoaded] = useState(false)
  const [demoAllowed, setDemoAllowed] = useState(true)
  const [demoBusy, setDemoBusy] = useState(false)
  const [drinks, setDrinks] = useState<string[]>([])

  // Every coffee ever offered, hidden and out-of-season ones too: old orders still count in the trends.
  useEffect(() => {
    let live = true
    void (async () => {
      let names = FALLBACK_DRINKS
      try {
        const r = await req("/api/menu/all")
        if (r.ok && r.d.items && r.d.items.length) names = r.d.items.map((x: Json) => x.name)
        else {
          const p = await fetch("/api/menu")
          const d = await p.json()
          if (p.ok && d.drinks && d.drinks.length) names = d.drinks.map((x: Json) => x.name)
        }
      } catch {
        /* fall back to the stock list */
      }
      if (live) setDrinks(Array.from(new Set(names)))
    })()
    return () => {
      live = false
    }
  }, [req])

  const q = new URLSearchParams({ days: String(f.days) })
  if (f.drink) q.set("drink", f.drink)
  if (f.items) q.set("items", f.items)
  if (f.who && f.who !== "all") q.set("who", f.who)
  const query = q.toString()

  const load = useCallback(async () => {
    const r = await req("/api/analytics/trends?" + query)
    setLoaded(true)
    if (!r.ok) {
      setTrend(null)
      setFailure(r.status === 403 ? "Trends are for owners only." : "Could not load the trends. Try Refresh.")
      return
    }
    setFailure("")
    setTrend(r.d)
  }, [req, query])

  // Heavier than the other tabs, so it refreshes every 30 s; a filter change reloads at once.
  useEffect(() => {
    void load()
    const t = setInterval(() => void load(), 30000)
    return () => clearInterval(t)
  }, [load])

  const loadDemo = async () => {
    setDemoBusy(true)
    try {
      const r = await req("/api/owner/demo-data", { method: "POST", body: { days: 14 } })
      if (r.status === 403) return setDemoAllowed(false)
      if (!r.ok) return toast(r.d.error || "Could not load the demo history")
      toast(`Added ${num(r.d.orders)} demo orders`)
      await load()
    } finally {
      setDemoBusy(false)
    }
  }

  const sum: Json = (trend && trend.summary) || {}
  const loyalty: Json | null = (trend && trend.loyalty) || null
  const hasOrders = !!trend && num(sum.orders) > 0
  const isDefault = f.days === DEFAULT.days && !f.drink && !f.items && f.who === "all"
  const share = num(sum.memberShare) > 1 ? num(sum.memberShare) : num(sum.memberShare) * 100
  const tiles: [React.ReactNode, string][] = [
    [num(sum.orders), "Orders"],
    [num(sum.coffees), "Coffees"],
    [num(sum.avgCoffeesPerOrder).toFixed(1), "Avg coffees per order"],
    [euro(sum.revenueCents), "Revenue"],
    [sum.peakHour == null ? "—" : hourRange(num(sum.peakHour)), "Peak hour"],
    [sum.busiestWeekday || "—", "Busiest day"],
    [Math.round(share) + "%", "Member share"],
    [sum.avgWaitSecs == null ? "—" : mmss(sum.avgWaitSecs), "Avg wait"],
  ]
  const byDay: Json[] = (trend && trend.byDay) || []
  const showDays = f.days > 1 && byDay.length > 1
  const drinkMix: Json[] = (trend && trend.drinkMix) || []
  const mixTotal = drinkMix.reduce((a, r) => a + num(r.coffees), 0)

  const emptyMsg = failure
    ? failure
    : isDefault
      ? "No orders in the last 7 days yet. Once customers order, you will see when the shop is busiest and what people choose."
      : "No orders match these filters. Try a wider range or fewer filters."

  return (
    <section id="viewTrends" className="flex flex-col gap-4">
      <Panel>
        <div className="filters flex flex-wrap items-end gap-x-6 gap-y-3.5">
          <div className="fgroup flex flex-col gap-1.5">
            <span className="lbl text-xs font-bold tracking-wide text-muted-foreground uppercase">Range</span>
            <Segmented
              label="Range"
              dataAttr="data-days"
              value={f.days}
              onChange={(v) => setF({ ...f, days: Number(v) })}
              items={[
                { v: 1, label: "Today", id: "rangeToday" },
                { v: 7, label: "7 days", id: "range7" },
                { v: 30, label: "30 days", id: "range30" },
              ]}
            />
          </div>
          <div className="fgroup flex flex-col gap-1.5">
            <label htmlFor="fDrink" className="text-xs font-bold tracking-wide text-muted-foreground uppercase">
              Coffee
            </label>
            <select id="fDrink" className={selectClass} value={f.drink} onChange={(e) => setF({ ...f, drink: e.target.value })}>
              <option value="">All coffees</option>
              {drinks.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
          <div className="fgroup flex flex-col gap-1.5">
            <span className="lbl text-xs font-bold tracking-wide text-muted-foreground uppercase">Coffees per order</span>
            <Segmented
              id="fItems"
              label="Coffees per order"
              dataAttr="data-v"
              value={f.items}
              onChange={(v) => setF({ ...f, items: String(v) })}
              items={[
                { v: "", label: "Any" },
                { v: "1", label: "1" },
                { v: "2", label: "2" },
                { v: "3+", label: "3+" },
              ]}
            />
          </div>
          <div className="fgroup flex flex-col gap-1.5">
            <span className="lbl text-xs font-bold tracking-wide text-muted-foreground uppercase">Customers</span>
            <Segmented
              id="fWho"
              label="Customers"
              dataAttr="data-v"
              value={f.who}
              onChange={(v) => setF({ ...f, who: String(v) })}
              items={[
                { v: "all", label: "Everyone" },
                { v: "member", label: "Members" },
                { v: "guest", label: "Guests" },
              ]}
            />
          </div>
          <div className="ml-auto flex gap-2">
            <Button id="resetFilters" variant="secondary" className="rounded-xl shadow-sm" onClick={() => setF(DEFAULT)}>
              <RotateCcw /> Reset
            </Button>
            <Button id="trendRefresh" variant="secondary" className="rounded-xl shadow-sm" onClick={() => void load()}>
              <RefreshCw /> Refresh
            </Button>
          </div>
        </div>
      </Panel>

      {loaded && !hasOrders && (
        <Panel id="trendEmpty" className="empty items-center text-center">
          <BarChart3 className="mx-auto mb-2 size-10 text-muted-foreground" />
          <p id="trendEmptyMsg" className="mx-auto mb-4 max-w-lg text-[15px] leading-normal text-muted-foreground">
            {emptyMsg}
          </p>
          {!failure && isDefault && demoAllowed && (
            <Button id="loadDemo" size="lg" className="rounded-xl shadow-md" disabled={demoBusy} onClick={loadDemo}>
              Load demo history
            </Button>
          )}
          {!failure && !demoAllowed && (
            <div id="demoNote" className="mt-3 text-sm text-muted-foreground">
              Demo history is switched off on this shop.
            </div>
          )}
        </Panel>
      )}

      {hasOrders && trend && (
        <div id="trendBody" className="flex flex-col gap-4">
          {loyalty && (
            <div className="grid gap-4 lg:grid-cols-2">
              <Panel
                title="Loyalty P&L — Won vs. Given Away"
                action={
                  <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-extrabold text-emerald-800 dark:text-emerald-300">
                    {loyalty.roiMultiple != null ? `${num(loyalty.roiMultiple)}× return on giveaways` : "No giveaways yet"}
                  </span>
                }
              >
                <div id="loyaltyRoi" className="grid grid-cols-2 gap-3">
                  <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                    <div className="text-xs font-bold tracking-wide text-emerald-900/75 uppercase dark:text-emerald-200/80">Won from members</div>
                    <div className="mt-1 text-2xl font-black text-emerald-800 tabular-nums dark:text-emerald-300">
                      +{euro(loyalty.memberRevenueCents)}
                    </div>
                    <div className="mt-1 text-xs text-emerald-900/75 dark:text-emerald-200/75">
                      {num(loyalty.memberOrders)} signed-in orders ({num(loyalty.uniqueMembers)} members)
                    </div>
                  </div>
                  <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
                    <div className="text-xs font-bold tracking-wide text-amber-900/75 uppercase dark:text-amber-200/80">Free coffees given</div>
                    <div className="mt-1 text-2xl font-black text-amber-900 tabular-nums dark:text-amber-300">
                      −{euro(loyalty.freeCoffeeCostCents)}
                    </div>
                    <div className="mt-1 text-xs text-amber-900/75 dark:text-amber-200/75">
                      {num(loyalty.freeCoffeesCount)} free coffees redeemed
                    </div>
                  </div>
                  <div className="rounded-2xl border border-rose-500/25 bg-rose-500/10 p-4">
                    <div className="text-xs font-bold tracking-wide text-rose-900/75 uppercase dark:text-rose-200/80">Promo discounts</div>
                    <div className="mt-1 text-2xl font-black text-rose-900 tabular-nums dark:text-rose-300">
                      −{euro(loyalty.promoDiscountCostCents)}
                    </div>
                    <div className="mt-1 text-xs text-rose-900/75 dark:text-rose-200/75">
                      {num(loyalty.promoOrdersCount)} discounted orders
                    </div>
                  </div>
                  <div className="rounded-2xl border bg-secondary/50 p-4">
                    <div className="text-xs font-bold tracking-wide text-muted-foreground uppercase">Total giveaway cost</div>
                    <div className="mt-1 text-2xl font-black tabular-nums">
                      −{euro(loyalty.totalGiveawayCostCents)}
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {num(loyalty.memberGrossCents) > 0
                        ? `${Math.round((num(loyalty.totalGiveawayCostCents) / num(loyalty.memberGrossCents)) * 100)}% of member gross`
                        : "0% of member gross"}
                    </div>
                  </div>
                </div>
              </Panel>

              <Panel title="Logged-in Members vs. Walk-in Guests">
                <div id="memberVsGuest" className="flex flex-col gap-3.5">
                  {(() => {
                    const totRev = Math.max(1, num(loyalty.memberRevenueCents) + num(loyalty.guestRevenueCents))
                    const memPct = Math.round((num(loyalty.memberRevenueCents) / totRev) * 100)
                    const guestPct = 100 - memPct
                    return (
                      <>
                        <div>
                          <div className="mb-1 flex justify-between text-sm">
                            <span className="font-bold text-primary">Logged-in members ({num(loyalty.memberOrders)} orders)</span>
                            <span className="font-extrabold tabular-nums">
                              {euro(loyalty.memberRevenueCents)} ({memPct}%)
                            </span>
                          </div>
                          <Bar pct={memPct} green />
                        </div>
                        <div>
                          <div className="mb-1 flex justify-between text-sm">
                            <span className="font-semibold text-muted-foreground">Walk-in guests ({num(loyalty.guestOrders)} orders)</span>
                            <span className="font-bold text-muted-foreground tabular-nums">
                              {euro(loyalty.guestRevenueCents)} ({guestPct}%)
                            </span>
                          </div>
                          <Bar pct={guestPct} />
                        </div>
                        <div className="mt-1 grid grid-cols-3 gap-2.5 border-t pt-3 text-center">
                          <div className="rounded-xl bg-secondary/50 p-2.5">
                            <div className="text-lg font-black tabular-nums">{num(loyalty.avgOrdersPerMember)}×</div>
                            <div className="text-[11px] font-semibold text-muted-foreground">Visits / member</div>
                          </div>
                          <div className="rounded-xl bg-secondary/50 p-2.5">
                            <div className="text-lg font-black tabular-nums">
                              {num(loyalty.uniqueMembers) > 0
                                ? `${Math.round((num(loyalty.repeatMembers) / num(loyalty.uniqueMembers)) * 100)}%`
                                : "0%"}
                            </div>
                            <div className="text-[11px] font-semibold text-muted-foreground">Repeat members</div>
                          </div>
                          <div className="rounded-xl bg-secondary/50 p-2.5">
                            <div className="text-lg font-black tabular-nums">{euro(loyalty.avgSpendMemberCents)}</div>
                            <div className="text-[11px] font-semibold text-muted-foreground">Avg member ticket</div>
                          </div>
                        </div>
                      </>
                    )
                  })()}
                </div>
              </Panel>
            </div>
          )}

          <Panel title="At a glance">
            <div id="trendSummary" className="stats trend-stats grid grid-cols-2 gap-3.5 md:grid-cols-4">
              {tiles.map(([v, l]) => (
                <StatTile key={l} value={v} label={l} />
              ))}
            </div>
          </Panel>

          <Panel
            title={<span id="hourTitle">{`${METRICS[metric].title}, opening to closing`}</span>}
            action={
              <div className="flex flex-wrap items-center gap-2">
                {metric !== "wait" && (
                  <Segmented
                    id="hourChartMode"
                    label="Chart type"
                    dataAttr="data-v"
                    size="sm"
                    value={hourMode}
                    onChange={(v) => setHourMode(String(v) as ChartMode)}
                    items={[
                      { v: "stacked", label: "Stacked" },
                      { v: "grouped", label: "Grouped" },
                      { v: "line", label: "Line" },
                      { v: "percent", label: "100% Mix" },
                    ]}
                  />
                )}
                <Segmented
                  id="hourMetric"
                  label="Metric"
                  dataAttr="data-m"
                  size="sm"
                  value={metric}
                  onChange={(v) => setMetric(String(v))}
                  items={[
                    { v: "orders", label: "Orders", id: "metricOrders" },
                    { v: "coffees", label: "Coffees", id: "metricCoffees" },
                    { v: "revenue", label: "Revenue", id: "metricRevenue" },
                    { v: "wait", label: "Avg wait", id: "metricWait" },
                  ]}
                />
              </div>
            }
          >
            <div id="hourChart">
              {metric === "wait" ? (
                <HourChart d={trend} metric={metric} />
              ) : (
                <SegmentedChart
                  mode={hourMode}
                  metric={metric as "orders" | "coffees" | "revenue"}
                  caption={`hour of day${trend.openHour != null ? ` · open ${pad2(num(trend.openHour))}:00–${pad2(num(trend.closeHour))}:00` : ""}`}
                  points={extractSeriesPoints(
                    (trend.byHour as Json[]) || [],
                    metric as "orders" | "coffees" | "revenue",
                    (h) => {
                      const hr = num(h.hour)
                      const open = trend.openHour == null ? -1 : num(trend.openHour)
                      const close = trend.closeHour == null ? 99 : num(trend.closeHour)
                      return {
                        key: String(hr),
                        label: pad2(hr),
                        title: hourRange(hr),
                        closed: hr < open || hr >= close,
                      }
                    },
                  )}
                />
              )}
            </div>
          </Panel>

          {showDays && (
            <Panel
              id="dayPanel"
              title="Daily trend — Logged-in vs. Discounted vs. Free vs. Guest"
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <Segmented
                    id="dayChartMode"
                    label="Daily chart type"
                    dataAttr="data-v"
                    size="sm"
                    value={dayMode}
                    onChange={(v) => setDayMode(String(v) as ChartMode)}
                    items={[
                      { v: "line", label: "Line" },
                      { v: "stacked", label: "Stacked" },
                      { v: "grouped", label: "Grouped" },
                      { v: "percent", label: "100% Mix" },
                    ]}
                  />
                  <Segmented
                    id="dayMetric"
                    label="Daily metric"
                    dataAttr="data-m"
                    size="sm"
                    value={dayMetric}
                    onChange={(v) => setDayMetric(String(v) as "orders" | "revenue")}
                    items={[
                      { v: "orders", label: "Orders" },
                      { v: "revenue", label: "Revenue" },
                    ]}
                  />
                </div>
              }
            >
              <div id="dayStrip">
                <SegmentedChart
                  mode={dayMode}
                  metric={dayMetric}
                  height={300}
                  points={extractSeriesPoints(byDay, dayMetric, (dy) => {
                    const dt = new Date(String(dy.date) + "T12:00:00")
                    const lbl = isNaN(dt.getTime())
                      ? String(dy.date).slice(5)
                      : dt.toLocaleDateString(undefined, { weekday: "short", day: "numeric" })
                    return { key: String(dy.date), label: lbl, title: String(dy.date) }
                  })}
                />
              </div>
            </Panel>
          )}

          <Panel title="Busy times: weekday × hour">
            <div id="heatmap">
              <Heatmap hm={trend.heatmap || {}} />
            </div>
          </Panel>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Coffees per order">
              <div id="itemsHist">
                <Hist rows={trend.itemsPerOrder || []} label={(r) => plural(num(r.items), "coffee")} valueKey="orders" total={num(sum.orders)} />
              </div>
            </Panel>
            <Panel title="What people order">
              <div id="drinkMix">
                <Hist rows={drinkMix} label={(r) => r.drink} valueKey="coffees" total={mixTotal} labelWidth={200} />
              </div>
            </Panel>
          </div>
        </div>
      )}
    </section>
  )
}
