import { useState } from "react"
import { Minus, Plus } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { Json } from "@/lib/api"
import { cn } from "@/lib/utils"
import { useConfirm } from "./Confirm"
import { Field, Muted, Panel } from "./Panel"
import { num, plural, usePoll, type Req } from "./util"

function promoState(p: Json): string {
  if (p.state) return String(p.state)
  if (p.endedAt || p.ended) return "ended"
  if (p.sentAt || p.sent) return "sent"
  return "draft"
}

const STATE_TINT: Record<string, string> = {
  draft: "bg-warn-container text-on-warn-container",
  sent: "bg-ok-container text-on-ok-container",
  ended: "bg-muted text-muted-foreground",
}

export default function Promos({ req }: { req: Req }) {
  const [promos, setPromos] = useState<Json[]>([])
  const [results, setResults] = useState<Record<string, string>>({})
  const [title, setTitle] = useState("")
  const [percent, setPercent] = useState(20)
  const [days, setDays] = useState("7")
  const [ask, confirmNode] = useConfirm()

  const load = async () => {
    const r = await req("/api/promos")
    setPromos((r.d && r.d.promos) || [])
  }
  usePoll(load, 10000)

  const step = (v: number) => setPercent(Math.max(5, Math.min(100, Math.round(v / 5) * 5)))

  const create = async () => {
    const validDays = Number(days)
    if (!title.trim()) return toast("Give the promo a title")
    if (!(validDays >= 1)) return toast("Valid days must be at least 1")
    const r = await req("/api/promos", { method: "POST", body: { title: title.trim(), percentOff: percent, validDays } })
    if (!r.ok) return toast(r.d.error || "Could not create the promo")
    toast(`Promo “${title.trim()}” created as a draft`)
    setTitle("")
    await load()
  }

  const send = async (id: string) => {
    const c = await req("/api/customers")
    const n = ((c.d && c.d.customers) || []).length
    if (!(await ask(`Send to ${n} member${n === 1 ? "" : "s"} by inbox and email?`, "Send"))) return
    const r = await req(`/api/promos/${id}/send`, { method: "POST", body: {} })
    if (!r.ok) return toast(r.d.error || "Could not send the promo")
    const d = r.d
    let msg = `Sent to ${plural(num(d.recipients), "member")}: ${num(d.inboxed)} in their inbox, ${num(d.emailed)} emailed`
    msg += num(d.emailFailed) ? `, ${plural(num(d.emailFailed), "email")} could not be delivered.` : "."
    setResults((m) => ({ ...m, [id]: msg }))
    toast(msg)
    await load()
  }

  const end = async (id: string) => {
    const r = await req(`/api/promos/${id}/end`, { method: "POST", body: {} })
    if (!r.ok) return toast(r.d.error || "Could not end the promo")
    toast("Promo ended")
    await load()
  }

  return (
    <section id="viewPromos" className="flex flex-col gap-4">
      <Panel title="New promo">
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Title" htmlFor="promoTitle" className="min-w-64 flex-2">
            <Input id="promoTitle" placeholder="e.g. Rainy-day flat white" className="h-11 rounded-xl" value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Discount" htmlFor="promoPercent" className="min-w-72 flex-2">
            <div className="pct-ctl flex items-center gap-2.5">
              <Button id="pctMinus" variant="neutral" size="icon-lg" className="rounded-xl shadow-sm" aria-label="Less" onClick={() => step(percent - 5)}>
                <Minus />
              </Button>
              <input
                id="promoPercent"
                type="range"
                min={5}
                max={100}
                step={5}
                value={percent}
                onChange={(e) => step(Number(e.target.value))}
                className="h-2 min-w-40 flex-1 accent-primary"
              />
              <Button id="pctPlus" variant="neutral" size="icon-lg" className="rounded-xl shadow-sm" aria-label="More" onClick={() => step(percent + 5)}>
                <Plus />
              </Button>
              <output id="promoPercentOut" htmlFor="promoPercent" className="min-w-16 text-center text-3xl font-black text-primary">
                {percent}%
              </output>
            </div>
          </Field>
          <Field label="Valid for (days)" htmlFor="promoDays" className="max-w-40 min-w-32">
            <Input id="promoDays" type="number" min={1} max={365} className="h-11 rounded-xl" value={days} onChange={(e) => setDays(e.target.value)} />
          </Field>
          <Button id="createPromo" size="lg" className="h-11 rounded-xl px-6 shadow-md" onClick={create}>
            Create promo
          </Button>
        </div>
        <Muted className="mt-3 block">
          A promo starts as a draft. Sending it puts it in every member's inbox and offers, and emails them. Guests never see promos.
        </Muted>
      </Panel>

      <Panel title="Your promos">
        <div id="promoList" className="flex flex-col gap-3">
          {promos.length ? (
            promos.map((p) => {
              const state = promoState(p)
              const validity = p.expiresAt ? `valid until ${new Date(num(p.expiresAt) * 1000).toLocaleDateString()}` : `valid ${num(p.validDays)} days`
              return (
                <div
                  key={p.id}
                  className={cn("promo flex flex-wrap items-center gap-4 rounded-2xl border bg-secondary/50 px-5 py-4 shadow-sm", state === "ended" && "opacity-60")}
                  data-id={p.id}
                  data-state={state}
                >
                  <div className="pct min-w-23 text-4xl font-black text-primary">{num(p.percentOff)}%</div>
                  <div className="info min-w-50 flex-1">
                    <b className="mb-0.5 block text-lg">
                      {p.title}
                      <Badge className={cn("state ml-2 rounded-full align-middle text-xs font-extrabold", state, STATE_TINT[state])}>{state.toUpperCase()}</Badge>
                    </b>
                    <Muted>{validity}</Muted>
                  </div>
                  {state !== "ended" && (
                    <div className="actions flex flex-wrap gap-2.5">
                      <Button className="sendPromo rounded-xl shadow-md" onClick={() => send(p.id)}>
                        {state === "sent" ? "Send again" : "Send to members"}
                      </Button>
                      <Button variant="neutral" className="endPromo rounded-xl border-destructive/50 text-destructive hover:bg-destructive/10" onClick={() => end(p.id)}>
                        End
                      </Button>
                    </div>
                  )}
                  {results[p.id] && <div className="promoResult basis-full text-sm text-on-ok-container">{results[p.id]}</div>}
                </div>
              )
            })
          ) : (
            <Muted>No promos yet. Create one above.</Muted>
          )}
        </div>
      </Panel>
      {confirmNode}
    </section>
  )
}
