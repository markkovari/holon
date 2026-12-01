import { Gift, Minus, Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { eur } from "@/lib/format"
import { cn } from "@/lib/utils"
import { unitPrice } from "./cart"
import { CoffeeCup } from "./CoffeeCup"
import { IdentityBanner } from "./shared"
import type { CartState, Menu, Offer } from "./types"

export default function OrderPanel({
  menu,
  cart,
  signedInAs,
  offers,
  promo,
  showFree,
  free,
  totals,
  coffeeCount,
  busy,
  name,
  onName,
  onSelect,
  onBump,
  onRemove,
  onOffer,
  onFree,
  onOrder,
  onSignIn,
}: {
  menu: Menu | null
  cart: CartState
  signedInAs: string | null
  offers: Offer[]
  promo: string | null
  showFree: boolean
  free: boolean
  totals: { gross: number; disc: number; net: number }
  coffeeCount: number
  busy: boolean
  name: string
  onName: (v: string) => void
  onSelect: (i: number) => void
  onBump: (i: number, by: 1 | -1) => void
  onRemove: (i: number) => void
  onOffer: (id: string) => void
  onFree: () => void
  onOrder: () => void
  onSignIn: () => void
}) {
  const n = coffeeCount
  return (
    <Card id="cart" className="stack gap-4 p-6 shadow-lg lg:sticky lg:top-5">
      {signedInAs === null && (
        <IdentityBanner
          id="banner"
          member={false}
          title="Guest"
          sub="Sign in to collect stamps & offers"
          action={
            <Button id="bannerSignIn" onClick={onSignIn} className="h-14 rounded-full px-7 text-xl font-extrabold shadow-md">
              Sign in
            </Button>
          }
        />
      )}
      <div id="summary" aria-live="polite" className={cn("min-h-8 text-2xl font-extrabold", n > 0 ? "has text-foreground" : "text-muted-foreground")}>
        {n ? `Your order · ${n} ${n === 1 ? "coffee" : "coffees"}` : "Tap a coffee to start"}
      </div>

      {cart.lines.length > 0 && menu && (
        <div id="cartLines" role="list" aria-label="Your order" className="grid max-h-[34vh] gap-2.5 overflow-auto p-1">
          {cart.lines.map((l, i) => (
            <div
              key={i}
              role="listitem"
              data-i={i}
              aria-current={i === cart.active}
              onClick={(e) => {
                if (!(e.target as HTMLElement).closest("button")) onSelect(i)
              }}
              className="line grid cursor-pointer grid-cols-1 items-center gap-3 rounded-2xl border-2 border-transparent bg-secondary py-3 pr-3 pl-4 shadow-sm transition-shadow aria-[current=true]:border-primary aria-[current=true]:bg-card aria-[current=true]:shadow-md sm:grid-cols-[auto_minmax(0,1fr)_auto]"
            >
              <CoffeeCup drink={l.drink} className="size-12" />
              <div>
                <b className="block text-xl leading-tight">{l.drink}</b>
                <small className="block text-base font-medium text-muted-foreground">
                  {[l.size, ...l.mods].join(" · ")} · {eur(unitPrice(menu, l))}
                </small>
              </div>
              <div className="qty flex items-center justify-end gap-2">
                <Button type="button" variant="outline" aria-label={`One fewer ${l.drink}`} onClick={() => onBump(i, -1)} className="qtyMinus size-14 rounded-full shadow-sm">
                  <Minus className="size-6" />
                </Button>
                <output aria-live="polite" className="min-w-9 text-center text-3xl font-extrabold">
                  {l.qty}
                </output>
                <Button type="button" variant="outline" aria-label={`One more ${l.drink}`} onClick={() => onBump(i, 1)} className="qtyPlus size-14 rounded-full shadow-sm">
                  <Plus className="size-6" />
                </Button>
                <Button type="button" variant="ghost" aria-label={`Remove ${l.drink}`} onClick={() => onRemove(i)} className="removeLine ml-1 size-11 rounded-full text-muted-foreground">
                  <X className="size-5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {signedInAs === null && (
        <Input
          id="nameInput"
          type="text"
          maxLength={24}
          placeholder="Your first name (optional)"
          aria-label="Your first name, optional"
          autoComplete="off"
          value={name}
          onChange={(e) => onName(e.target.value)}
          className="field h-16 rounded-2xl bg-background px-5 text-xl shadow-xs md:text-xl"
        />
      )}

      {cart.lines.length > 0 && offers.length > 0 && (
        <div id="offersWrap">
          <div className="mb-1.5 text-xs font-extrabold tracking-wider text-muted-foreground uppercase">
            Apply a discount
          </div>
          <div id="offers" className="row flex flex-wrap gap-2">
            {offers.slice(0, 3).map((o) => (
              <button
                key={o.id}
                type="button"
                data-promo={o.id}
                aria-pressed={o.id === promo}
                aria-label={`${o.title}, use ${o.percentOff} percent off`}
                onClick={() => onOffer(o.id)}
                className="offer lift flex items-center gap-1.5 rounded-xl border-2 border-emerald-500/40 bg-emerald-50 px-3.5 py-2 text-sm font-bold text-emerald-900 shadow-xs aria-pressed:border-emerald-600 aria-pressed:bg-emerald-600 aria-pressed:text-white"
              >
                <span>−{o.percentOff}%</span>
                <span className="font-medium opacity-85">{o.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {showFree && (
        <div id="freeWrap">
          <button
            id="freeCoffee"
            type="button"
            aria-pressed={free}
            onClick={onFree}
            className="lift flex min-h-[76px] w-full items-center justify-center gap-3 rounded-2xl border-2 border-emerald-500/50 bg-emerald-50 text-2xl font-extrabold text-emerald-800 shadow-md aria-pressed:border-emerald-600 aria-pressed:bg-emerald-600 aria-pressed:text-white"
          >
            <Gift className="size-7" /> Use my free coffee
          </button>
        </div>
      )}

      <Button
        id="orderBtn"
        disabled={!n || busy}
        onClick={onOrder}
        className="big h-24 w-full rounded-3xl text-3xl font-extrabold tracking-tight shadow-xl transition-all hover:-translate-y-0.5 active:translate-y-0.5 active:shadow-md disabled:shadow-none"
      >
        <span id="total">
          {!n ? (
            "Order"
          ) : totals.disc ? (
            <>
              Order · <s className="mr-2 text-xl font-medium opacity-70">{eur(totals.gross)}</s>
              {eur(totals.net)}
            </>
          ) : (
            <>Order · {eur(totals.net)}</>
          )}
        </span>
      </Button>
    </Card>
  )
}
