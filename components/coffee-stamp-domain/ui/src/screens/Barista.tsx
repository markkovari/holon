import { useCallback, useEffect, useRef, useState } from "react"
import { ArrowRight, Check, Coffee, Minus, Plus, Star } from "lucide-react"
import { toast } from "sonner"
import { ThemeToggle } from "@/components/ThemeToggle"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { call, type Json } from "@/lib/api"
import { eur, plural } from "@/lib/format"
import { Link, useTitle } from "@/lib/router"
import { StaffGate, useStaff, type StaffRole } from "@/lib/staff"
import { cn } from "@/lib/utils"

const ALLOWED: StaffRole[] = ["barista", "owner"]
const FALLBACK_DRINKS = ["Oat Flat White", "Double Espresso", "Iced Caramel Latte", "Pour-Over Single Origin", "Ceremonial Matcha"]

const approved = (o: Json) => o.purchaseApprovedAt != null && o.purchaseApprovedAt !== 0

function waitInfo(o: Json) {
  const since = o.status === "ready" ? o.readyAt : o.status === "brewing" ? o.brewingAt : o.placedAt
  const secs = Math.max(0, Math.floor(Date.now() / 1000) - (since || o.placedAt || 0))
  const mins = Math.floor(secs / 60)
  return { label: mins < 1 ? "< 1 min" : mins + " min", slow: mins >= 5 }
}

let audio: AudioContext | undefined
function beep() {
  try {
    audio = audio || new AudioContext()
    const o = audio.createOscillator()
    const g = audio.createGain()
    o.frequency.value = 880
    g.gain.value = 0.08
    o.connect(g)
    g.connect(audio.destination)
    o.start()
    o.stop(audio.currentTime + 0.18)
  } catch {
    /* no audio device */
  }
}

const COLUMNS = [
  { status: "queued", title: "Queued", count: "cntQueued", body: "colQueued", tone: "bg-warn/20 text-amber-700 dark:text-amber-300", edge: "border-l-warn" },
  { status: "brewing", title: "Brewing", count: "cntBrewing", body: "colBrewing", tone: "bg-sky-500/15 text-sky-700 dark:text-sky-300", edge: "border-l-sky-500" },
  { status: "ready", title: "Ready for pickup", count: "cntReady", body: "colReady", tone: "bg-ok/20 text-emerald-700 dark:text-emerald-300", edge: "border-l-ok" },
] as const

export default function Barista() {
  useTitle("Barista — Roast & Ritual")
  const staff = useStaff(ALLOWED)
  const [shop, setShop] = useState("Roast & Ritual Coffee")
  useEffect(() => {
    call("/api/config").then((c) => c.shopName && setShop(c.shopName)).catch(() => {})
  }, [])

  if (!staff.me) {
    return <StaffGate staff={staff} title="Barista sign-in" blurb="Staff only. Sign in to work the order queue." />
  }
  return <Board staff={staff} shop={shop} />
}

function Board({ staff, shop }: { staff: ReturnType<typeof useStaff>; shop: string }) {
  const { api, role } = staff
  const [data, setData] = useState<Json>({ orders: [], counts: { queued: 0, brewing: 0, ready: 0, pickedUp: 0 } })
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  const [drinks, setDrinks] = useState<Json[]>(FALLBACK_DRINKS.map((name) => ({ name })))
  const [beepOn, setBeepOn] = useState(false)
  const [, tick] = useState(0)
  const seen = useRef<Set<string> | null>(null) // null until the first load, so nothing flashes on boot
  const beepRef = useRef(beepOn)
  useEffect(() => {
    beepRef.current = beepOn
  }, [beepOn])

  const [walkName, setWalkName] = useState("")
  const [walkDrink, setWalkDrink] = useState(FALLBACK_DRINKS[0])
  const [walkQty, setWalkQty] = useState(1)

  const poll = useCallback(async () => {
    const d = await api("/api/orders")
    const orders: Json[] = d.orders || []
    const added = new Set<string>()
    if (seen.current) orders.forEach((o) => !seen.current!.has(o.id) && added.add(o.id))
    seen.current = new Set(orders.map((o) => o.id))
    setData(d)
    if (added.size) {
      setFresh(added)
      if (beepRef.current) beep()
      setTimeout(() => setFresh(new Set()), 3500)
    }
  }, [api])

  useEffect(() => {
    void poll().catch(() => {})
    const t = setInterval(() => poll().catch(() => {}), 3000)
    const clock = setInterval(() => tick((n) => n + 1), 30000) // wait labels age without a new order
    return () => {
      clearInterval(t)
      clearInterval(clock)
    }
  }, [poll])

  useEffect(() => {
    const load = async () => {
      try {
        const d = await call("/api/menu")
        if (d.drinks?.length) {
          setDrinks(d.drinks)
          setWalkDrink((cur) => (d.drinks.some((x: Json) => x.name === cur) ? cur : d.drinks[0].name))
        }
      } catch {
        /* keep the fallback list */
      }
    }
    void load()
    const t = setInterval(load, 5 * 60 * 1000) // the owner can change the menu any time
    return () => clearInterval(t)
  }, [])

  const run = async (path: string, ok: (d: Json) => string, bad: string) => {
    try {
      const d = await api(path, { method: "POST", body: {} })
      toast(ok(d))
      await poll()
    } catch (e) {
      toast.error((e as Error).message || bad)
    }
  }
  const advance = (id: string) =>
    run(
      `/api/orders/${id}/advance`,
      (d) => {
        const o = d.order
        return o.status === "picked_up" ? `#${o.orderNumber} handed over · paid ✓` : `#${o.orderNumber} → ${String(o.status).replace("_", " ").toUpperCase()}`
      },
      "Could not move that order",
    )
  // Purchase approved: the one event that credits the stamp and uses up an offer.
  const approve = (id: string) =>
    run(`/api/orders/${id}/approve`, (d) => `#${d.order.orderNumber} paid ✓` + (d.card ? " · stamp added" : ""), "Could not mark that as paid")

  const qty = Math.min(10, Math.max(1, walkQty || 1))
  const addWalkin = async () => {
    const body: Json = { items: [{ drink: walkDrink, size: "Regular", qty }] }
    if (walkName.trim()) body.name = walkName.trim()
    try {
      const d = await api("/api/orders", { method: "POST", body })
      setWalkName("")
      setWalkQty(1)
      toast(`Added #${d.order.orderNumber} · ${qty > 1 ? qty + "× " : ""}${walkDrink}`)
      await poll()
    } catch (e) {
      toast.error((e as Error).message || "Could not add the order")
    }
  }

  const orders: Json[] = data.orders || []
  const c = data.counts || { queued: 0, brewing: 0, ready: 0, pickedUp: 0 }
  const t = data.stateTimings || {}

  return (
    <div id="app" className="mx-auto flex min-h-screen max-w-[1600px] flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="grid size-12 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-md">
            <Coffee className="size-6" />
          </div>
          <div>
            <h1 id="shopTitle" className="text-2xl font-bold leading-tight">{shop}</h1>
            <p className="text-sm text-muted-foreground">Live order queue</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <ThemeToggle />
          <label className="inline-flex items-center gap-2 text-sm text-muted-foreground">
            <input id="beepToggle" type="checkbox" className="size-4 accent-primary" checked={beepOn} onChange={(e) => setBeepOn(e.target.checked)} />
            Sound on new order
          </label>
          {role === "owner" && (
            <Link id="ownerLink" to="/owner" className="text-sm font-semibold text-primary hover:underline">
              Owner view →
            </Link>
          )}
          <Badge id="roleBadge" className="rounded-full px-3.5 py-1.5 text-xs font-extrabold tracking-widest shadow-sm">
            {role.toUpperCase()}
          </Badge>
          <Button id="signOut" variant="outline" className="rounded-xl shadow-xs" onClick={staff.signOut}>
            Sign out
          </Button>
        </div>
      </header>

      <Card className="flex-row flex-wrap items-center gap-3 px-4 py-3 elev-2" size="sm">
        <b className="text-sm text-primary">Walk-in</b>
        <Input id="walkinName" className="h-11 min-w-40 flex-1 rounded-xl" placeholder="Guest name (optional)" value={walkName} onChange={(e) => setWalkName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addWalkin()} />
        <select
          id="walkinDrink"
          value={walkDrink}
          onChange={(e) => setWalkDrink(e.target.value)}
          className="h-11 rounded-xl border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {drinks.map((d) => (
            <option key={d.name} value={d.name}>
              {d.name}
              {d.priceCents ? " · €" + (d.priceCents / 100).toFixed(2) : ""}
            </option>
          ))}
        </select>
        <span className="inline-flex items-center overflow-hidden rounded-xl border border-input bg-background shadow-xs" aria-label="Number of coffees">
          <Button id="walkinMinus" type="button" variant="ghost" className="h-11 w-10 rounded-none" aria-label="One fewer" onClick={() => setWalkQty(Math.max(1, qty - 1))}>
            <Minus />
          </Button>
          <input id="walkinQty" type="number" min={1} max={10} aria-label="Coffees" value={walkQty} onChange={(e) => setWalkQty(parseInt(e.target.value, 10) || 1)} className="w-11 bg-transparent text-center font-extrabold outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
          <Button id="walkinPlus" type="button" variant="ghost" className="h-11 w-10 rounded-none" aria-label="One more" onClick={() => setWalkQty(Math.min(10, qty + 1))}>
            <Plus />
          </Button>
        </span>
        <Button id="walkinAdd" type="button" className="h-11 rounded-xl px-5 font-bold shadow-md" onClick={addWalkin}>
          Add order
        </Button>
        <span id="queueMeta" className="ml-auto text-sm text-muted-foreground">
          {`${c.queued + c.brewing + c.ready} active · ${c.pickedUp} done · avg prep ${data.avgPrepSecs || t.avgPrepSecs || 0}s`}
        </span>
      </Card>

      <div id="board" className="grid flex-1 grid-cols-1 items-start gap-4 lg:grid-cols-3">
        {COLUMNS.map((col) => {
          const list = orders.filter((o) => o.status === col.status).sort((a, b) => a.orderNumber - b.orderNumber)
          return (
            <section key={col.status} className="rounded-3xl bg-muted/70 p-3.5 shadow-inner ring-1 ring-border">
              <h3 className="mb-3 flex items-center justify-between px-1 text-xl font-bold">
                <span>{col.title}</span>
                <span id={col.count} className={cn("rounded-full px-3 py-0.5 text-sm font-extrabold", col.tone)}>{c[col.status]}</span>
              </h3>
              <div id={col.body} className="flex flex-col gap-3">
                {list.length ? (
                  list.map((o) => <Ticket key={o.id} o={o} edge={col.edge} fresh={fresh.has(o.id)} onAdvance={advance} onApprove={approve} />)
                ) : (
                  <div className="empty py-8 text-center text-muted-foreground">Nothing here</div>
                )}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

// One ticket per order: what to make, who it is for, what to take, and one big button.
// Identity is information, not a decision: the kiosk already showed the customer who it is bound to.
function Ticket({ o, edge, fresh, onAdvance, onApprove }: { o: Json; edge: string; fresh: boolean; onAdvance(id: string): void; onApprove(id: string): void }) {
  const w = waitInfo(o)
  const paid = approved(o)
  const member = !!(o.boundTo || o.cardId)
  const memberName = o.boundTo || o.customerName || "member"
  const charge = o.chargeCents != null ? o.chargeCents : o.priceCents - (o.discountCents || 0)
  const count = o.itemCount || (o.items || []).reduce((n: number, i: Json) => n + (i.qty || 1), 0)
  const pct = o.priceCents > 0 ? Math.round((o.discountCents / o.priceCents) * 100) : 0
  const main = o.status === "queued" ? "Start brewing" : o.status === "brewing" ? "Mark ready" : paid ? "Handed over ✓" : "Paid ✓ & handed over"

  return (
    <Card
      className={cn("ticket gap-0 border-l-[6px] p-4 elev-2", edge, fresh && "new")}
      data-id={o.id}
      data-status={o.status}
      data-paid={paid ? "1" : "0"}
    >
      <div className="t-top flex items-baseline justify-between gap-3">
        <span className="t-num text-3xl font-black leading-none text-primary">#{o.orderNumber}</span>
        <span className="t-count flex-1 text-[15px] font-extrabold text-muted-foreground">{plural(count, "coffee")}</span>
        <span className={cn("t-wait whitespace-nowrap text-sm font-bold text-muted-foreground", w.slow && "slow text-amber-600")}>{w.label}</span>
      </div>
      <div className="items my-3 flex flex-col gap-1.5">
        {(o.items || []).map((it: Json, i: number) => {
          const opts = [it.size, (it.mods || []).length ? it.mods.join(", ") : ""].filter(Boolean).join(" · ")
          return (
            <div key={i} className="item flex flex-wrap items-baseline gap-x-2.5 rounded-xl bg-muted px-3 py-2">
              <span className="i-name text-xl font-extrabold">{it.drink}</span>
              <span className="i-qty text-xl font-black text-primary">×{it.qty || 1}</span>
              <span className="i-opts basis-full text-sm font-semibold text-muted-foreground">{opts}</span>
            </div>
          )
        })}
      </div>
      {member ? (
        <div className="identity member flex items-center gap-1.5 text-[17px] font-bold text-primary">
          {memberName} <Star className="size-4 fill-current" /> member
        </div>
      ) : (
        <div className="identity guest text-[17px] font-bold text-muted-foreground">
          Guest{o.customerName && o.customerName !== "Guest" ? " · " + o.customerName : ""}
        </div>
      )}
      <div className="chips my-2 flex flex-wrap gap-1.5">
        {o.freeCoffee && <Badge className="chip free rounded-full bg-accent text-accent-foreground">FREE COFFEE</Badge>}
        {o.discountCents > 0 && !o.freeCoffee && (
          <Badge className="chip promo rounded-full bg-ok/20 text-emerald-700">{o.priceCents > 0 ? `−${pct}% promo` : `−${eur(o.discountCents)}`}</Badge>
        )}
        {paid && <Badge className="paidChip rounded-full bg-ok/20 text-emerald-700"><Check /> Paid</Badge>}
      </div>
      <div className="charge mb-3 flex items-baseline justify-between rounded-xl bg-muted px-3.5 py-2">
        <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Charge</span>
        <b className="text-3xl font-black text-primary">{eur(charge)}</b>
      </div>
      <div className="actions flex items-stretch gap-2.5">
        <Button className="advance h-14 flex-1 rounded-xl text-lg font-extrabold shadow-md" type="button" onClick={() => onAdvance(o.id)}>
          {main} {o.status !== "ready" && <ArrowRight />}
        </Button>
        {!paid && (
          <Button className="approve h-14 rounded-xl border-ok/50 px-4 font-extrabold text-emerald-700" variant="outline" type="button" title="The customer paid up front" onClick={() => onApprove(o.id)}>
            Paid ✓
          </Button>
        )}
      </div>
    </Card>
  )
}
