import { useCallback, useEffect, useMemo, useState } from "react"
import { Coffee, ExternalLink, Gift, LogOut, Sparkles, Tag } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { ApiError, call, CUSTOMER_TOKEN_KEY, storedToken, type Json } from "@/lib/api"
import { eur } from "@/lib/format"
import { cn } from "@/lib/utils"
import { CoffeeCup } from "./kiosk/CoffeeCup"

interface GlobalOrder {
  id: string
  shopSlug: string
  shopName: string
  summary: string
  chargeCents: number
  discountCents?: number
  freeCoffee?: boolean
  status: string
  approved: boolean
  placedAt: number
}

function fmtWhen(ts: number): string {
  if (!ts) return ""
  const d = new Date(ts * 1000)
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
    " · " +
    d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
}

export default function Customer() {
  const [token, setToken] = useState(() => storedToken.get(CUSTOMER_TOKEN_KEY))
  const [mode, setMode] = useState<"login" | "register">("login")
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")

  const [me, setMe] = useState<Json | null>(null)
  const [card, setCard] = useState<Json | null>(null)
  const [offers, setOffers] = useState<Json[]>([])
  const [orders, setOrders] = useState<GlobalOrder[]>([])
  const [shopFilter, setShopFilter] = useState<string>("all")
  const [kindFilter, setKindFilter] = useState<"all" | "free" | "discounted">("all")

  useEffect(() => {
    document.title = "My Coffee Passport"
  }, [])

  const signOut = useCallback(() => {
    storedToken.clear(CUSTOMER_TOKEN_KEY)
    setToken("")
    setMe(null)
    setCard(null)
    setOffers([])
    setOrders([])
  }, [])

  const load = useCallback(async (tok: string) => {
    if (!tok) return
    try {
      const [m, c, o, ord] = await Promise.all([
        call("/api/me", { token: tok }),
        call("/api/me/card", { token: tok }).catch(() => null),
        call<{ offers?: Json[] }>("/api/me/offers", { token: tok }).catch(() => ({ offers: [] })),
        call<{ orders?: Json[]; globalOrders?: GlobalOrder[] }>("/api/me/orders", { token: tok }).catch(() => ({
          orders: [],
          globalOrders: [],
        })),
      ])
      setMe(m)
      setCard(c)
      setOffers(o.offers || [])
      if (ord.globalOrders && ord.globalOrders.length > 0) {
        setOrders(ord.globalOrders)
      } else {
        setOrders(
          (ord.orders || []).map((x) => ({
            id: String(x.id),
            shopSlug: "default",
            shopName: "Roast & Ritual Coffee",
            summary: Array.isArray(x.items)
              ? x.items.map((it: Json) => `${it.qty ?? 1}× ${it.drink}`).join(", ")
              : "Coffee order",
            chargeCents: Number(x.chargeCents ?? 0),
            discountCents: Number(x.discountCents ?? 0),
            freeCoffee: Boolean(x.freeCoffee),
            status: String(x.status ?? ""),
            approved: Boolean(x.purchaseApprovedAt),
            placedAt: Number(x.placedAt ?? 0),
          })),
        )
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        signOut()
      }
    }
  }, [signOut])

  useEffect(() => {
    if (token) void load(token)
  }, [token, load])

  const submitAuth = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr("")
    setBusy(true)
    try {
      if (mode === "register") {
        await call("/api/register", { method: "POST", body: { name: name.trim(), email: email.trim(), password } })
        toast("Account created!")
      }
      const res = await call<{ access_token: string }>("/api/login", {
        method: "POST",
        body: { email: email.trim(), password },
      })
      storedToken.set(CUSTOMER_TOKEN_KEY, res.access_token)
      setToken(res.access_token)
      setPassword("")
    } catch (ex) {
      setErr((ex as Error).message || "Sign in failed")
    } finally {
      setBusy(false)
    }
  }

  const shops = useMemo(() => {
    const map = new Map<string, string>()
    for (const o of orders) map.set(o.shopSlug, o.shopName)
    return Array.from(map.entries())
  }, [orders])

  const filteredOrders = useMemo(() => {
    return orders.filter((o) => {
      if (shopFilter !== "all" && o.shopSlug !== shopFilter) return false
      if (kindFilter === "free" && !o.freeCoffee) return false
      if (kindFilter === "discounted" && !((o.discountCents ?? 0) > 0 && !o.freeCoffee)) return false
      return true
    })
  }, [orders, shopFilter, kindFilter])

  if (!token || !me) {
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5 py-10">
        <Card className="flex flex-col gap-5 rounded-3xl p-7 shadow-xl">
          <div className="flex items-center gap-3">
            <span className="grid size-12 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-md">
              <Coffee className="size-6" />
            </span>
            <div>
              <h1 className="text-2xl font-black tracking-tight">My Coffee Passport</h1>
              <p className="text-sm text-muted-foreground">Your stamps, free coffees &amp; visits across cafés</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded-2xl bg-secondary p-1">
            <button
              type="button"
              onClick={() => setMode("login")}
              className={cn("rounded-xl py-2 text-sm font-bold", mode === "login" ? "bg-card shadow-sm" : "text-muted-foreground")}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => setMode("register")}
              className={cn("rounded-xl py-2 text-sm font-bold", mode === "register" ? "bg-card shadow-sm" : "text-muted-foreground")}
            >
              Create account
            </button>
          </div>

          <form onSubmit={submitAuth} className="flex flex-col gap-3">
            {mode === "register" && (
              <Input
                placeholder="Your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="h-12 rounded-xl"
              />
            )}
            <Input
              type="email"
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="h-12 rounded-xl"
            />
            <Input
              type="password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              className="h-12 rounded-xl"
            />
            {err && <div className="text-sm font-semibold text-destructive">{err}</div>}
            <Button type="submit" disabled={busy} className="h-12 rounded-xl text-base font-extrabold">
              {mode === "register" ? "Create Passport" : "Open My Passport"}
            </Button>
          </form>

          <div className="flex items-center justify-center gap-4 text-sm font-semibold text-muted-foreground">
            <a href="/" className="hover:text-foreground">
              ← Back to Kiosk
            </a>
            <span>·</span>
            <a href="/shops" className="hover:text-foreground">
              Browse Cafés &amp; Deals →
            </a>
          </div>
        </Card>
      </div>
    )
  }

  const need = Number(card?.stampsRequired || 8)
  const have = Math.min(Number(card?.global?.stamps ?? card?.card?.stamps ?? 0), need)
  const left = Math.max(0, need - have)
  const vouchers = Number(card?.global?.vouchers ?? Math.max(0, Number(card?.card?.freeCoffeesEarned || 0) - Number(card?.card?.freeCoffeesRedeemed || 0)))
  const savedCents = Number(card?.global?.savedCents ?? orders.reduce((a, o) => a + Number(o.discountCents ?? 0), 0))
  const totalSpentCents = orders.reduce((a, o) => a + (o.approved ? o.chargeCents : 0), 0)

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 pb-16 sm:px-6">
      {/* Hero Passport Banner */}
      <header className="relative mb-6 overflow-hidden rounded-[2rem] bg-gradient-to-r from-[#26140d] via-[#3c2014] to-[#57301e] p-6 text-amber-50 shadow-xl sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="mb-1 inline-flex items-center gap-1.5 rounded-full bg-amber-400/20 px-3 py-0.5 text-xs font-extrabold tracking-widest text-amber-200 uppercase">
              <Sparkles className="size-3.5" /> Coffee Passport
            </div>
            <h1 className="text-3xl font-black tracking-tight text-white sm:text-4xl">
              Hi {String(me.name || "there")} 👋
            </h1>
            <p className="mt-1 text-sm text-amber-100/75">{String(me.email || "")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="rounded-full border-white/25 bg-white/12 text-white hover:bg-white/20 hover:text-white">
              <a href="/shops">Cafés &amp; Deals</a>
            </Button>
            <Button asChild variant="outline" className="rounded-full border-white/25 bg-white/12 text-white hover:bg-white/20 hover:text-white">
              <a href="/">Order Coffee</a>
            </Button>
            <Button
              variant="outline"
              onClick={signOut}
              className="rounded-full border-white/25 bg-white/12 text-white hover:bg-white/20 hover:text-white"
            >
              <LogOut className="size-4" /> Sign out
            </Button>
          </div>
        </div>

        {/* Visual Stamp Card */}
        <div className="mt-6 rounded-2xl border border-white/15 bg-black/20 p-5 backdrop-blur">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-extrabold tracking-wide text-amber-200 uppercase">
              Stamp progress · {have} / {need}
            </span>
            <span className="text-sm font-semibold text-amber-100/90">
              {left > 0 ? `${left} more ${left === 1 ? "coffee" : "coffees"} at any café until a free one` : "Free coffee ready!"}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2.5">
            {Array.from({ length: need }, (_, i) => (
              <span
                key={i}
                className={cn(
                  "grid size-11 place-items-center rounded-full border-2 text-lg transition-all",
                  i < have
                    ? "border-amber-300 bg-amber-400/25 shadow-md"
                    : "border-dashed border-white/25 bg-white/5",
                )}
              >
                {i < have ? "☕" : ""}
              </span>
            ))}
          </div>
          {vouchers > 0 && (
            <div className="mt-4 inline-flex items-center gap-2 rounded-xl bg-emerald-400/20 px-4 py-2 text-sm font-extrabold text-emerald-200">
              <Gift className="size-4" /> You have {vouchers} free {vouchers === 1 ? "coffee" : "coffees"} ready to redeem at any café!
            </div>
          )}
        </div>

        {/* Summary KPIs */}
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl bg-white/10 p-3.5">
            <div className="text-xs font-bold text-amber-100/70 uppercase">Orders</div>
            <div className="mt-0.5 text-2xl font-black text-white tabular-nums">{orders.length}</div>
          </div>
          <div className="rounded-2xl bg-white/10 p-3.5">
            <div className="text-xs font-bold text-amber-100/70 uppercase">Cafés visited</div>
            <div className="mt-0.5 text-2xl font-black text-white tabular-nums">{shops.length}</div>
          </div>
          <div className="rounded-2xl bg-emerald-400/20 p-3.5">
            <div className="text-xs font-bold text-emerald-200 uppercase">Total saved</div>
            <div className="mt-0.5 text-2xl font-black text-emerald-100 tabular-nums">{eur(savedCents)}</div>
          </div>
          <div className="rounded-2xl bg-white/10 p-3.5">
            <div className="text-xs font-bold text-amber-100/70 uppercase">Total spent</div>
            <div className="mt-0.5 text-2xl font-black text-white tabular-nums">{eur(totalSpentCents)}</div>
          </div>
        </div>
      </header>

      {/* Active Discounts */}
      {offers.length > 0 && (
        <section className="mb-6">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-extrabold tracking-widest text-muted-foreground uppercase">
            <Tag className="size-4 text-primary" /> Your active discounts
          </h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {offers.map((o) => (
              <Card key={String(o.id)} className="flex items-center justify-between gap-3 rounded-2xl p-4 shadow-sm">
                <div>
                  <div className="font-extrabold">{String(o.title)}</div>
                  <span
                    className={cn(
                      "mt-1 inline-block rounded-full px-2.5 py-0.5 text-xs font-bold",
                      o.scope === "global" ? "bg-sky-500/15 text-sky-800" : "bg-amber-500/20 text-amber-900",
                    )}
                  >
                    {o.scope === "global" ? "Valid at all cafés" : "Shop-local offer"}
                  </span>
                </div>
                <span className="rounded-xl bg-emerald-500/15 px-3 py-1.5 text-lg font-black text-emerald-800">
                  −{Number(o.percentOff)}%
                </span>
              </Card>
            ))}
          </div>
        </section>
      )}

      {/* Order History Across Cafés */}
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-extrabold tracking-widest text-muted-foreground uppercase">
            Order history ({filteredOrders.length})
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {(["all", "free", "discounted"] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKindFilter(k)}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs font-bold transition-all",
                  kindFilter === k ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-muted-foreground",
                )}
              >
                {k === "all" ? "All" : k === "free" ? "Free coffees" : "Discounted"}
              </button>
            ))}
            {shops.length > 1 && (
              <select
                aria-label="Filter by café"
                value={shopFilter}
                onChange={(e) => setShopFilter(e.target.value)}
                className="h-7 rounded-full border border-border bg-card px-3 text-xs font-bold"
              >
                <option value="all">All cafés</option>
                {shops.map(([slug, label]) => (
                  <option key={slug} value={slug}>
                    {label}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {filteredOrders.length === 0 ? (
          <Card className="rounded-2xl p-8 text-center text-muted-foreground">
            No orders match this filter yet.
          </Card>
        ) : (
          <div id="customerHistory" className="flex flex-col gap-3">
            {filteredOrders.map((o) => (
              <Card key={o.id} className="flex flex-wrap items-center justify-between gap-4 rounded-2xl p-4 shadow-sm">
                <div className="flex min-w-0 items-center gap-3.5">
                  <CoffeeCup drink={o.summary} className="size-13" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-lg font-black">{o.summary || "Coffee order"}</span>
                      {o.freeCoffee && (
                        <span className="rounded-full bg-violet-500/15 px-2.5 py-0.5 text-xs font-extrabold text-violet-800">
                          🎁 Free coffee
                        </span>
                      )}
                      {!o.freeCoffee && (o.discountCents ?? 0) > 0 && (
                        <span className="rounded-full bg-sky-500/15 px-2.5 py-0.5 text-xs font-extrabold text-sky-800">
                          Saved {eur(o.discountCents ?? 0)}
                        </span>
                      )}
                      {o.approved && !o.freeCoffee && (
                        <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-xs font-bold text-amber-900">
                          +1 ☕
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                      <a
                        href={`/t/${encodeURIComponent(o.shopSlug)}`}
                        className="inline-flex items-center gap-1 font-bold text-foreground hover:text-primary"
                      >
                        {o.shopName} <ExternalLink className="size-3" />
                      </a>
                      <span>·</span>
                      <span>{fmtWhen(o.placedAt)}</span>
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xl font-black tabular-nums">
                    {o.freeCoffee ? "€0.00" : eur(o.chargeCents)}
                  </div>
                  <div className="text-xs font-semibold text-muted-foreground capitalize">
                    {o.approved ? "Paid ✓" : o.status || "Pending"}
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
