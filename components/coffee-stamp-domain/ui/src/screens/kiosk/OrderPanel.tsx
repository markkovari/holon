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
  onSize,
  onMod,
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
  onSize: (i: number, size: string) => void
  onMod: (i: number, mod: string) => void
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
        <div id="cartLines" role="list" aria-label="Your order" className="grid max-h-[46vh] gap-3 overflow-auto p-1">
          {cart.lines.map((l, i) => (
            <div
              key={i}
              role="listitem"
              data-i={i}
              aria-current={i === cart.active}
              onClick={(e) => {
                if (!(e.target as HTMLElement).closest("button")) onSelect(i)
              }}
              className="line flex cursor-pointer flex-col gap-3 rounded-2xl border-2 border-border/70 bg-secondary/45 p-4 shadow-sm transition-shadow aria-[current=true]:border-primary aria-[current=true]:bg-card aria-[current=true]:shadow-md"
            >
              <div className="flex items-center gap-3">
                <CoffeeCup drink={l.drink} className="size-13" />
                <div className="min-w-0 flex-1">
                  <b className="block text-2xl leading-tight font-black tracking-tight">{l.drink}</b>
                  <span className="text-base font-extrabold text-primary tabular-nums">{eur(unitPrice(menu, l))}</span>
                </div>
                <div className="qty flex items-center gap-1.5">
                  <Button type="button" variant="outline" aria-label={`One fewer ${l.drink}`} onClick={() => onBump(i, -1)} className="qtyMinus size-12 rounded-full shadow-sm">
                    <Minus className="size-5" />
                  </Button>
                  <output aria-live="polite" className="min-w-8 text-center text-2xl font-extrabold">
                    {l.qty}
                  </output>
                  <Button type="button" variant="outline" aria-label={`One more ${l.drink}`} onClick={() => onBump(i, 1)} className="qtyPlus size-12 rounded-full shadow-sm">
                    <Plus className="size-5" />
                  </Button>
                  <Button type="button" variant="ghost" aria-label={`Remove ${l.drink}`} onClick={() => onRemove(i)} className="removeLine size-10 rounded-full text-muted-foreground">
                    <X className="size-5" />
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
                {menu.sizes.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Size for ${l.drink}`}>
                    <span className="mr-1 text-[11px] font-extrabold tracking-wider text-muted-foreground uppercase">Size</span>
                    {menu.sizes.map((s) => {
                      const on = l.size === s.name
                      return (
                        <button
                          key={s.name}
                          type="button"
                          data-size={s.name}
                          aria-pressed={on}
                          onClick={() => onSize(i, s.name)}
                          className={cn(
                            "seg size min-h-[42px] rounded-xl border-2 px-3.5 py-1.5 text-sm font-bold transition-all",
                            on
                              ? "border-primary bg-primary text-primary-foreground shadow-sm"
                              : "border-border bg-card text-foreground hover:border-primary/50",
                          )}
                        >
                          {s.name}
                          {s.extraCents > 0 && <small className="ml-1 text-xs font-medium opacity-75">+{eur(s.extraCents)}</small>}
                        </button>
                      )
                    })}
                  </div>
                )}
                {menu.mods.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Extras for ${l.drink}`}>
                    <span className="mr-1 text-[11px] font-extrabold tracking-wider text-muted-foreground uppercase">Extras</span>
                    {menu.mods.map((m) => {
                      const on = l.mods.includes(m.name)
                      return (
                        <button
                          key={m.name}
                          type="button"
                          data-mod={m.name}
                          aria-pressed={on}
                          onClick={() => onMod(i, m.name)}
                          className={cn(
                            "mod min-h-[42px] rounded-xl border-2 px-3.5 py-1.5 text-sm font-bold transition-all",
                            on
                              ? "border-primary bg-primary text-primary-foreground shadow-sm"
                              : "border-border bg-card text-foreground hover:border-primary/50",
                          )}
                        >
                          {m.name}
                          {m.extraCents > 0 && <small className="ml-1 text-xs font-medium opacity-75">+{eur(m.extraCents)}</small>}
                        </button>
                      )
                    })}
                  </div>
                )}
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
                className="offer lift flex items-center gap-1.5 rounded-xl border-2 border-emerald-500/40 bg-emerald-50 px-3.5 py-2 text-sm font-bold text-emerald-900 shadow-xs aria-pressed:border-emerald-600 aria-pressed:bg-emerald-600 aria-pressed:text-white dark:bg-emerald-500/15 dark:text-emerald-200"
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
            className="lift flex min-h-[76px] w-full items-center justify-center gap-3 rounded-2xl border-2 border-emerald-500/50 bg-emerald-50 text-2xl font-extrabold text-emerald-800 shadow-md aria-pressed:border-emerald-600 aria-pressed:bg-emerald-600 aria-pressed:text-white dark:bg-emerald-500/15 dark:text-emerald-200"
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
