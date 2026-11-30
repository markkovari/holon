import { useState } from "react"
import type { Json } from "@/lib/api"
import { cn } from "@/lib/utils"
import { Bar, Muted, Panel, StatTile } from "./Panel"
import { num, usePoll, type Req } from "./util"

const KIND_TINT: Record<string, string> = {
  bound: "bg-teal-500/15 text-teal-700",
  order: "bg-info-container text-on-info-container",
  voucher: "bg-ok-container text-on-ok-container",
  sent: "bg-warn-container text-on-warn-container",
  purchase: "bg-ok-container text-on-ok-container",
  stamp: "bg-warn-container text-on-warn-container",
  claim: "bg-warn-container text-on-warn-container",
}

function kindClass(kind: string) {
  if (kind === "order.bound") return "bound"
  if (kind.startsWith("order.")) return "order"
  if (kind.startsWith("voucher.")) return "voucher"
  if (kind.startsWith("promo.")) return "sent"
  if (kind.startsWith("purchase.")) return "purchase"
  if (kind.startsWith("stamp.")) return "stamp"
  if (kind.startsWith("claim.")) return "claim"
  return ""
}

export default function Overview({ req }: { req: Req }) {
  const [a, setA] = useState<Json>({})
  const [e, setE] = useState<Json>({})
  const [s, setS] = useState<Json>({})

  usePoll(async () => {
    const [ar, er, sr] = await Promise.all([req("/api/analytics"), req("/api/events"), req("/api/stats")])
    setA(ar.d || {})
    setE(er.d || {})
    setS(sr.d || {})
  }, 10000)

  const k = a.kpis || {}
  const st = a.stateTimings || {}
  const stages = [
    { label: "Queued (wait for barista)", secs: num(st.avgQueuedSecs), green: false },
    { label: "Brewing (active prep)", secs: num(st.avgBrewingSecs), green: false },
    { label: "Ready (pickup wait)", secs: num(st.avgReadySecs), green: true },
    { label: "Total, placed → picked up", secs: num(st.avgTotalSecs), green: true },
  ]
  const maxSecs = Math.max(1, ...stages.map((x) => x.secs))
  const funnel: Json[] = a.funnel || []
  const maxF = Math.max(1, ...funnel.map((f) => num(f.count)))
  const drinks: Json[] = (a.topDrinks && a.topDrinks.length ? a.topDrinks : a.stampedDrinks) || []
  const maxD = Math.max(1, ...drinks.map((x) => num(x.count)))
  const evs: Json[] = e.events || []

  return (
    <section id="viewOverview" className="flex flex-col gap-4">
      <Panel title="Today at a glance">
        <div id="kpis" className="stats grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3.5">
          <StatTile value={num(k.totalOrders)} label="Orders placed" />
          <StatTile value={num(s.totalMembers)} label="Members" />
          <StatTile value={num(k.uniqueCustomers)} label="Unique customers" />
          <StatTile value={num(k.stampClaims)} label="Stamps claimed" />
          <StatTile value={num(k.freeCoffeesRedeemed)} label="Free coffees given" />
          <StatTile value={`${num(k.avgPrepSecs)}s`} label="Avg prep time" />
        </div>
      </Panel>

      <Panel title="Average time per order state">
        <div id="timings" className="flex flex-col gap-3">
          {stages.map((x) => (
            <div key={x.label} className="bar-row">
              <div className="mb-1 flex justify-between text-sm">
                <span>{x.label}</span>
                <b>{x.secs}s</b>
              </div>
              <Bar pct={Math.round((x.secs / maxSecs) * 100)} green={x.green} />
            </div>
          ))}
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Loyalty conversion funnel">
          <div id="funnel" className="flex flex-col gap-3">
            {funnel.length ? (
              funnel.map((f) => (
                <div key={f.eventName} className="bar-row">
                  <div className="mb-1 flex justify-between text-sm">
                    <span>{f.eventName}</span>
                    <span>
                      <b>{num(f.count)}</b> ({Math.round(num(f.conversionRate) * 100)}%)
                    </span>
                  </div>
                  <Bar pct={Math.round((num(f.count) / maxF) * 100)} green />
                </div>
              ))
            ) : (
              <Muted>No events yet.</Muted>
            )}
          </div>
        </Panel>
        <Panel title="Top drinks ordered">
          <div id="drinks" className="flex flex-col gap-3">
            {drinks.length ? (
              drinks.map((x) => (
                <div key={x.drink} className="bar-row">
                  <div className="mb-1 flex justify-between text-sm">
                    <span>{x.drink}</span>
                    <b>{num(x.count)}</b>
                  </div>
                  <Bar pct={Math.round((num(x.count) / maxD) * 100)} />
                </div>
              ))
            ) : (
              <Muted>No drink events yet.</Muted>
            )}
          </div>
        </Panel>
      </div>

      <Panel
        title={
          <>
            Event stream (<code id="busTopic" className="font-mono text-sm">{e.topic || "coffee.events"}</code>)
          </>
        }
        action={
          <Muted id="busMeta">
            {`consumer: ${e.consumerGroup || "analytics-projector"} · pending lag: ${num(e.pending)} · drained: ${num(a.drainedNow)}`}
          </Muted>
        }
      >
        <div id="eventFeed" className="event-list flex max-h-85 flex-col gap-1.5 overflow-y-auto">
          {evs.length ? (
            evs.map((ev, i) => {
              const kind = String(ev.kind || "")
              const cls = kindClass(kind)
              return (
                <div key={i} className="ev-row flex items-center gap-2.5 rounded-xl border bg-secondary/50 px-3 py-2 text-sm">
                  <span className={cn("ev-kind rounded-md px-2 py-0.5 font-mono text-[11px] font-bold whitespace-nowrap", cls, KIND_TINT[cls] || "bg-primary/10 text-primary")}>{kind}</span>
                  <span>{ev.summary}</span>
                </div>
              )
            })
          ) : (
            <Muted>No domain events published yet.</Muted>
          )}
        </div>
      </Panel>
    </section>
  )
}
