import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { Bell, Coffee, LogIn, LogOut } from "lucide-react"
import { ThemeToggle } from "@/components/ThemeToggle"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { call, ApiError, type Json } from "@/lib/api"
import { cn } from "@/lib/utils"
import { addUnit, bump, coffees, dropGone, editLine, first, remove, totals as calcTotals, usualPicks } from "./kiosk/cart"
import ConfirmScreen from "./kiosk/ConfirmScreen"
import InboxSheet from "./kiosk/InboxSheet"
import MenuColumn from "./kiosk/MenuColumn"
import OrderPanel from "./kiosk/OrderPanel"
import SignInSheet from "./kiosk/SignInSheet"
import type { KioskCall } from "./kiosk/shared"
import { emptyCart, MAX_COFFEES, type Bind, type CartState, type Menu, type Offer, type Order } from "./kiosk/types"

const IDLE_SECS = 90
const WARN_SECS = 15
const tooMany = () => toast.error(`That's the most we can make in one order (${MAX_COFFEES}).`)

interface Session {
  token: string
  me: Json
}

// A shared terminal: the customer's token lives in memory only, never in storage.
export default function Kiosk() {
  const [menu, setMenu] = useState<Menu | null>(null)
  const [menuError, setMenuError] = useState(false)
  const [shopName, setShopName] = useState("Roast & Ritual")
  const [cart, setCart] = useState<CartState>(emptyCart)
  const [promo, setPromo] = useState<string | null>(null)
  const [free, setFree] = useState(false)
  const [guestName, setGuestName] = useState("")
  const [busy, setBusy] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const [card, setCard] = useState<Json | null>(null)
  const [offers, setOffers] = useState<Offer[]>([])
  const [orders, setOrders] = useState<Json[]>([])
  const [globalOrders, setGlobalOrders] = useState<Json[]>([])
  const [unread, setUnread] = useState(0)
  const [sheet, setSheet] = useState(false)
  const [inbox, setInbox] = useState(false)
  const [confirm, setConfirm] = useState<{ order: Order; bind: Bind | null } | null>(null)
  const [idleNote, setIdleNote] = useState("")

  const tokenRef = useRef<string | null>(null)
  const bindIdRef = useRef<string | null>(null)
  const confirmOpenRef = useRef(false)
  useEffect(() => {
    confirmOpenRef.current = confirm !== null
  }, [confirm])

  /* ---------- api ---------- */
  const signOutRef = useRef<(silent: boolean) => void>(() => {})
  const api = useCallback<KioskCall>(async (path, opts = {}) => {
    try {
      return await call(path, {
        method: opts.method,
        body: opts.body,
        token: opts.anon ? null : tokenRef.current,
      }).then((d) => d as never)
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.net) throw new Error("We can't reach the shop right now. Please try again.", { cause: e })
        if (e.status === 401 && tokenRef.current && !opts.anon) {
          signOutRef.current(true)
          throw new Error("You were signed out. Please sign in again.", { cause: e })
        }
      }
      throw e
    }
  }, [])

  /* ---------- menu ---------- */
  const loadMenu = useCallback(async () => {
    try {
      setMenu(await api<Menu>("/api/menu", { anon: true }))
      setMenuError(false)
    } catch (e) {
      setMenuError(true)
      toast.error((e as Error).message)
    }
  }, [api])

  // The owner can change the menu any time: re-read it, and drop cart lines that are no longer on it.
  const refreshMenu = useCallback(async () => {
    let fresh: Menu
    try {
      fresh = await api<Menu>("/api/menu", { anon: true })
    } catch {
      return
    }
    setMenu(fresh)
    setCart((c) => {
      const { state, gone } = dropGone(c, fresh)
      ;[...new Set(gone)].forEach((n) => toast.error(`${n} is no longer available`))
      return gone.length ? state : c
    })
  }, [api])

  useEffect(() => {
    void loadMenu()
    api<{ shopName?: string }>("/api/config", { anon: true })
      .then((c) => {
        if (c.shopName) {
          setShopName(c.shopName)
          document.title = c.shopName + " — Order"
        }
      })
      .catch(() => {})
    const t = setInterval(() => void refreshMenu(), 5 * 60 * 1000)
    return () => clearInterval(t)
  }, [api, loadMenu, refreshMenu])

  /* ---------- member ---------- */
  const refreshMember = useCallback(async () => {
    const [c, o, ord, inb] = await Promise.all([
      api("/api/me/card").catch(() => null),
      api<{ offers?: Offer[] }>("/api/me/offers").catch(() => ({ offers: [] as Offer[] })),
      api<{ orders?: Json[]; globalOrders?: Json[] }>("/api/me/orders").catch(() => ({ orders: [] as Json[], globalOrders: [] as Json[] })),
      api<{ unread?: number }>("/api/me/inbox").catch(() => ({ unread: 0 })),
    ])
    if (!tokenRef.current) return
    setCard(c)
    setOffers(o.offers || [])
    setOrders(ord.orders || [])
    setGlobalOrders(ord.globalOrders || [])
    setUnread(inb.unread || 0)
  }, [api])

  const closeConfirm = useCallback(() => {
    if (confirmOpenRef.current && bindIdRef.current) {
      void call(`/api/kiosk/pair/${encodeURIComponent(bindIdRef.current)}/close`, { method: "POST" }).catch(() => {})
    }
    bindIdRef.current = null
    confirmOpenRef.current = false
    setConfirm(null)
    void refreshMenu()
  }, [refreshMenu])

  const resetCart = useCallback(() => {
    setCart(emptyCart)
    setPromo(null)
    setFree(false)
    setGuestName("")
  }, [])

  const signOut = useCallback(
    (silent: boolean) => {
      const t = tokenRef.current
      tokenRef.current = null
      if (t) void fetch("/api/logout", { method: "POST", headers: { authorization: "Bearer " + t } }).catch(() => {})
      setSession(null)
      setCard(null)
      setOffers([])
      setOrders([])
      setGlobalOrders([])
      setUnread(0)
      setIdleNote("")
      setInbox(false)
      closeConfirm()
      resetCart()
      if (!silent) toast("Signed out. See you next time!")
    },
    [closeConfirm, resetCart],
  )
  useEffect(() => {
    signOutRef.current = signOut
  }, [signOut])

  const signIn = useCallback(
    async (token: string, name?: string) => {
      tokenRef.current = token
      let me: Json
      try {
        me = await api("/api/me")
      } catch {
        tokenRef.current = null
        return
      }
      if (!me.name && name) me.name = name
      setSession({ token, me })
      toast.success(`Welcome back, ${first(me.name) || "friend"}!`)
      await refreshMember()
    },
    [api, refreshMember],
  )

  /* ---------- idle sign-out ---------- */
  const idleLeft = useRef(IDLE_SECS)
  useEffect(() => {
    if (!session) return
    idleLeft.current = IDLE_SECS
    const tick = setInterval(() => {
      if (confirmOpenRef.current) {
        idleLeft.current = IDLE_SECS
        setIdleNote("")
        return
      }
      idleLeft.current -= 1
      if (idleLeft.current <= 0) {
        signOutRef.current(true)
        toast("Signed out to keep your account safe.")
      } else if (idleLeft.current <= WARN_SECS) setIdleNote(`Signing out in ${idleLeft.current}s — tap to stay`)
    }, 1000)
    const touch = () => {
      idleLeft.current = IDLE_SECS
      setIdleNote("")
    }
    const evs = ["pointerdown", "keydown", "touchstart"]
    evs.forEach((e) => document.addEventListener(e, touch, { passive: true }))
    return () => {
      clearInterval(tick)
      evs.forEach((e) => document.removeEventListener(e, touch))
    }
  }, [session])

  /* ---------- derived ---------- */
  const signedIn = session !== null
  const freeVouchers = useMemo(
    () => (card?.vouchers || []).filter((v: Json) => !v.redeemed && !v.redeemedAt && v.status !== "redeemed"),
    [card],
  )
  const showFree = signedIn && freeVouchers.length > 0
  const freeOn = free && showFree
  const offer = offers.find((o) => o.id === promo)
  const totals = useMemo(() => (menu ? calcTotals(menu, cart, freeOn, offer) : { gross: 0, disc: 0, net: 0 }), [menu, cart, freeOn, offer])
  const usual = useMemo(() => (menu && signedIn ? usualPicks(orders, menu) : []), [menu, signedIn, orders])

  /* ---------- cart handlers ---------- */
  const apply = (r: CartState | "max" | "empty") => {
    if (r === "max") return tooMany()
    if (r === "empty") return void toast("Pick a drink first.")
    setCart(r)
  }
  const onDrink = (name: string) => menu && apply(addUnit(cart, menu, name))
  const onSize = (i: number, size: string) =>
    apply(
      editLine(cart, i, (n) => {
        n.size = size
      }),
    )
  const onMod = (i: number, m: string) =>
    apply(
      editLine(cart, i, (n) => {
        n.mods = n.mods.includes(m) ? n.mods.filter((x) => x !== m) : [...n.mods, m]
      }),
    )
  const onUsual = (i: number) => {
    const pick = usual[i]
    if (!pick) return
    let room = MAX_COFFEES
    const lines = []
    for (const it of pick.items) {
      const q = Math.min(it.qty, room)
      if (q > 0) lines.push({ ...it, mods: [...it.mods], qty: q })
      room -= q
    }
    setCart({ lines, active: 0 })
    toast("In your cart. Tap Order when you're ready.")
  }

  const placeOrder = async () => {
    if (!cart.lines.length || busy) return
    setBusy(true)
    try {
      const body: Json = { items: cart.lines.map((l) => ({ drink: l.drink, size: l.size, mods: l.mods, qty: l.qty })) }
      if (tokenRef.current) {
        if (offer) body.promoId = offer.id
        if (freeOn) body.freeCoffee = true
      } else if (guestName.trim()) body.name = guestName.trim()
      const res = await api<{ order: Order; bind: Bind | null }>("/api/orders", { method: "POST", body })
      resetCart()
      setConfirm({ order: res.order, bind: res.bind })
      if (tokenRef.current) void refreshMember()
    } catch (e) {
      toast.error((e as Error).message)
      void refreshMenu()
    } finally {
      setBusy(false)
    }
  }

  const onApproved = useCallback(() => {
    if (tokenRef.current) void refreshMember()
  }, [refreshMember])

  /* ---------- card ---------- */
  const need: number = card?.stampsRequired || 8
  const have = Math.min(card?.card?.stamps || 0, need)
  const left: number = card?.stampsRemaining ?? Math.max(0, need - have)
  const name = session ? first(session.me.name) : ""

  return (
    <div className="wrap mx-auto max-w-[1840px] px-4 pt-4 pb-10 select-none lg:px-10 lg:pt-7">
      <header className="relative mb-7 overflow-hidden rounded-[2rem] bg-gradient-to-r from-[#26140d] via-[#3c2014] to-[#57301e] px-7 py-6 text-amber-50 shadow-xl lg:px-10 lg:py-8">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 size-80 rounded-full bg-amber-400/15 blur-3xl"
        />
        <div className="relative flex flex-wrap items-center justify-between gap-6">
          <div id="brand" className="flex min-w-0 flex-1 items-center gap-5">
            <span
              className="grid size-20 shrink-0 place-items-center rounded-3xl border border-amber-200/25 bg-amber-400/15 text-amber-200 shadow-inner"
              aria-hidden="true"
            >
              <Coffee className="size-10" />
            </span>
            <div className="min-w-0">
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-amber-400/20 px-3 py-0.5 text-xs font-extrabold tracking-widest text-amber-200 uppercase">
                  Freshly brewed to order
                </span>
                <span className="rounded-full bg-white/10 px-3 py-0.5 text-xs font-bold text-amber-100/90">
                  ☕ Collect {need} stamps anywhere → Free coffee
                </span>
                <a
                  href="/"
                  className="rounded-full border border-white/20 bg-white/10 px-3 py-0.5 text-xs font-bold text-amber-100 transition hover:bg-white/20"
                >
                  📍 All cafés &amp; deals
                </a>
              </div>
              <h1
                id="shopName"
                className="truncate text-4xl leading-none font-black tracking-tight text-white lg:text-6xl"
              >
                {shopName}
              </h1>
              <p className="mt-1.5 text-base font-medium text-amber-100/80 lg:text-lg">
                Tap a coffee below to customize size &amp; extras right in your order.
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-3">
            <ThemeToggle variant="hero" />
            {idleNote && (
              <span id="idleNote" role="status" className="rounded-full bg-amber-400/20 px-4 py-2 text-base font-bold text-amber-200">
                {idleNote}
              </span>
            )}
            {signedIn && (
              <Button
                id="inboxBtn"
                variant="outline"
                aria-label="Open your messages"
                onClick={() => setInbox(true)}
                className="hbtn relative h-15 rounded-full border-white/25 bg-white/12 px-6 text-lg font-bold text-white shadow-md backdrop-blur hover:bg-white/20 hover:text-white"
              >
                <Bell className="size-5" /> Messages
                {unread > 0 && (
                  <span
                    id="inboxBadge"
                    aria-label="unread"
                    className="absolute -top-2 -right-1 grid h-7 min-w-7 place-items-center rounded-full bg-amber-400 px-2 text-sm font-black text-stone-950 shadow-md"
                  >
                    {unread}
                  </span>
                )}
              </Button>
            )}
            {signedIn && (
              <Button
                id="signOutBtn"
                variant="outline"
                aria-label="Sign out"
                onClick={() => signOut(false)}
                className="hbtn h-15 rounded-full border-white/25 bg-white/12 px-6 text-lg font-bold text-white shadow-md backdrop-blur hover:bg-white/20 hover:text-white"
              >
                <LogOut className="size-5" /> Sign out
              </Button>
            )}
          </div>
        </div>
      </header>

      <main className="grid items-start gap-9 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <MenuColumn
          menu={menu}
          cart={cart}
          usual={usual}
          onDrink={onDrink}
          onUsual={onUsual}
          menuError={menuError}
          onRetry={() => void loadMenu()}
        />

        <aside className="stack flex flex-col gap-5">
          {signedIn && (
            <Card id="signedIn" className="stack gap-3.5 p-5 shadow-lg">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div id="greeting" className="text-2xl font-extrabold">
                  Hi {name || "there"} 👋
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-extrabold text-primary">
                    ☕ {have}/{need} stamps
                  </span>
                  {offers.length > 0 && (
                    <span className="rounded-full bg-sky-500/15 px-2.5 py-1 text-xs font-extrabold text-sky-800">
                      {offers.length} {offers.length === 1 ? "offer" : "offers"}
                    </span>
                  )}
                  {Number(card?.global?.savedCents || 0) > 0 && (
                    <span id="savedBadge" className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-extrabold text-emerald-800">
                      Saved €{(Number(card?.global?.savedCents || 0) / 100).toFixed(2)}
                    </span>
                  )}
                </div>
              </div>
              {card && (
                <div id="card">
                  <div id="cardDots" aria-hidden="true" className="my-1.5 flex flex-wrap gap-2">
                    {Array.from({ length: need }, (_, i) => (
                      <span
                        key={i}
                        className={cn(
                          "dot grid size-9 place-items-center rounded-full border-3 border-dashed border-border text-base shadow-xs",
                          i < have && "on border-solid border-primary bg-accent shadow-sm",
                        )}
                      >
                        {i < have ? "☕" : ""}
                      </span>
                    ))}
                  </div>
                  <div id="cardText" className="text-sm font-medium text-muted-foreground">
                    {left > 0 ? `${left} more ${left === 1 ? "coffee" : "coffees"} at any café until a free one` : "Your next coffee is on us!"}
                  </div>
                  {freeVouchers.length > 0 && (
                    <div id="voucherNote" className="mt-2.5 rounded-xl border border-emerald-500/50 bg-emerald-50 px-3.5 py-2.5 text-sm font-bold text-emerald-800 shadow-xs">
                      🎁 Free coffee ready{freeVouchers.length > 1 ? ` (×${freeVouchers.length})` : ""}! Pick a drink and tap “Use my free coffee”.
                    </div>
                  )}
                </div>
              )}

              {globalOrders.length > 0 && (
                <div id="passportHistory" className="border-t pt-2.5">
                  <div className="mb-1.5 flex items-center justify-between text-[11px] font-extrabold tracking-wider text-muted-foreground uppercase">
                    <span>Recent visits across cafés</span>
                    <a href="/me" className="text-primary hover:underline">
                      Full history →
                    </a>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {globalOrders.slice(0, 2).map((o) => (
                      <div key={String(o.id)} className="flex items-center justify-between gap-2 rounded-xl border bg-secondary/35 px-3 py-1.5 text-xs">
                        <div className="min-w-0">
                          <span className="font-bold">{String(o.shopName || o.shopSlug)}</span>
                          <span className="text-muted-foreground"> · {String(o.summary || "Coffee")}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {o.freeCoffee ? (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-extrabold text-emerald-800">
                              FREE
                            </span>
                          ) : (
                            <span className="font-bold tabular-nums">€{(Number(o.chargeCents || 0) / 100).toFixed(2)}</span>
                          )}
                          {o.approved && !o.freeCoffee && (
                            <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                              +1 ☕
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </Card>
          )}

          <OrderPanel
            menu={menu}
            cart={cart}
            signedInAs={session ? session.me.name || "" : null}
            offers={offers}
            promo={offer?.id ?? null}
            showFree={showFree}
            free={freeOn}
            totals={totals}
            coffeeCount={coffees(cart)}
            busy={busy}
            name={guestName}
            onName={setGuestName}
            onSelect={(i) => setCart((c) => ({ ...c, active: i }))}
            onBump={(i, by) => apply(bump(cart, i, by))}
            onRemove={(i) => setCart(remove(cart, i))}
            onSize={onSize}
            onMod={onMod}
            onOffer={(id) => {
              const on = promo === id
              setPromo(on ? null : id)
              if (!on) setFree(false)
            }}
            onFree={() => {
              setFree(!freeOn)
              if (!freeOn) setPromo(null)
            }}
            onOrder={() => void placeOrder()}
            onSignIn={() => setSheet(true)}
          />

          {!signedIn && (
            <div id="signStrip">
              <Button
                id="signInBtn"
                variant="outline"
                onClick={() => setSheet(true)}
                className="h-20 w-full rounded-3xl border-2 border-dashed bg-card/60 text-xl font-semibold text-muted-foreground shadow-sm hover:text-foreground hover:shadow-md"
              >
                <LogIn className="size-6" /> Sign in for stamps &amp; offers
              </Button>
            </div>
          )}
        </aside>
      </main>

      {sheet && <SignInSheet api={api} onSignedIn={signIn} onClose={() => setSheet(false)} />}
      {inbox && <InboxSheet api={api} onClose={() => setInbox(false)} onRead={() => setUnread(0)} />}
      {confirm && (
        <ConfirmScreen
          key={confirm.order.id}
          order={confirm.order}
          bind={confirm.bind}
          api={api}
          onClose={closeConfirm}
          onApproved={onApproved}
          onBindId={(id) => (bindIdRef.current = id)}
        />
      )}
    </div>
  )
}
