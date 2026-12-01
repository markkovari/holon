import { Badge } from "@/components/ui/badge"
import { eur } from "@/lib/format"
import { cn } from "@/lib/utils"
import { activeLine, shortDate, unitPrice } from "./cart"
import { CoffeeCup } from "./CoffeeCup"
import type { CartState, Line, Menu } from "./types"

const pill = "min-h-[68px] rounded-2xl border-2 bg-card px-6 text-xl font-bold whitespace-nowrap shadow-sm transition-all"
const pillOn = "border-primary bg-primary text-primary-foreground shadow-md"
const pillOff = "border-border hover:border-primary/50 hover:shadow-md"

export default function MenuColumn({
  menu,
  cart,
  usual,
  onDrink,
  onSize,
  onMod,
  onUsual,
  menuError,
  onRetry,
}: {
  menu: Menu | null
  cart: CartState
  usual: { items: Line[] }[]
  onDrink: (name: string) => void
  onSize: (name: string) => void
  onMod: (name: string) => void
  onUsual: (i: number) => void
  menuError: boolean
  onRetry: () => void
}) {
  const act = activeLine(cart)

  const cats = new Map<string, Menu["drinks"]>()
  for (const d of menu?.drinks ?? []) {
    const c = d.category || "Coffee"
    if (!cats.has(c)) cats.set(c, [])
    cats.get(c)!.push(d)
  }

  return (
    <div id="leftCol" className="flex min-h-0 flex-col gap-5 lg:h-[calc(100vh-170px)] lg:min-h-[640px]">
      {usual.length > 0 && menu && (
        <section id="usualWrap" aria-labelledby="h-usual" className="flex-none">
          <h2 id="h-usual" className="mb-2 text-lg font-bold tracking-widest text-primary uppercase">
            Order again
          </h2>
          <div id="usualRow" className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(320px,1fr))]">
            {usual.map((p, i) => {
              const f = p.items[0]
              const total = p.items.reduce((a, it) => a + unitPrice(menu, it) * it.qty, 0)
              return (
                <button
                  key={i}
                  type="button"
                  data-i={i}
                  data-drink={f.drink}
                  data-size={f.size}
                  onClick={() => onUsual(i)}
                  className="usual lift flex items-center justify-between gap-3 rounded-2xl border bg-card px-5 py-3 text-left text-xl font-bold shadow-md"
                >
                  <span>
                    {p.items.map((it) => `${it.qty > 1 ? it.qty + "× " : ""}${it.drink}`).join(" · ")}
                    <small className="block text-base font-medium text-muted-foreground">
                      {p.items.map((it) => [it.size, ...it.mods].join(" · ")).join("  |  ")}
                    </small>
                  </span>
                  <i className="text-xl whitespace-nowrap text-primary not-italic">{eur(total)}</i>
                </button>
              )
            })}
          </div>
        </section>
      )}

      <section aria-labelledby="h-drink" className="menuSec flex min-h-0 flex-1 flex-col">
        <h2 id="h-drink" className="mb-2 text-lg font-bold tracking-widest text-primary uppercase">
          1 · Pick your drink
        </h2>
        <div
          id="menu"
          role="group"
          aria-label="Drinks"
          className="grid min-h-[260px] flex-1 content-start gap-x-6 gap-y-5 overflow-y-auto overscroll-contain p-1.5 pr-3 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))]"
        >
          {menuError && !menu && (
            <p className="sub text-xl text-muted-foreground">
              The menu isn't loading.{" "}
              <button id="menuRetry" type="button" onClick={onRetry} className="small-btn rounded-2xl bg-primary px-5 py-2 font-bold text-primary-foreground shadow-md">
                Try again
              </button>
            </p>
          )}
          {[...cats].map(([cat, drinks]) => (
            <div key={cat} className="cat">
              <h3 className="catName mb-2 text-base font-bold tracking-widest text-muted-foreground uppercase">{cat}</h3>
              <div className="catGrid grid gap-3">
                {[...drinks]
                  .sort((a, b) => Number(!!b.seasonal) - Number(!!a.seasonal))
                  .map((d) => (
                    <button
                      key={d.name}
                      type="button"
                      data-drink={d.name}
                      aria-pressed={!!act && act.drink === d.name}
                      onClick={() => onDrink(d.name)}
                      className={cn(
                        "drink lift flex min-h-[136px] items-center gap-4 rounded-3xl border-2 bg-card px-5 py-4 text-left shadow-md",
                        "aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:shadow-lg",
                      )}
                    >
                      <CoffeeCup drink={d.name} className="size-16" />
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <b className="text-2xl leading-tight [overflow-wrap:anywhere]">{d.name}</b>
                        {d.description && (
                          <em className="desc line-clamp-2 text-base leading-snug font-normal text-muted-foreground not-italic">
                            {d.description}
                          </em>
                        )}
                        <span className="foot mt-1 flex flex-wrap items-center justify-between gap-2">
                          <span className="price text-2xl font-black text-primary">{eur(d.priceCents)}</span>
                          {d.seasonal && (
                            <Badge className="badge h-auto rounded-full border border-amber-600/40 bg-amber-100 px-2.5 py-0.5 text-sm font-bold text-amber-900">
                              🍂 Seasonal{d.until ? ` · until ${shortDate(d.until)}` : ""}
                            </Badge>
                          )}
                        </span>
                      </div>
                    </button>
                  ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="optrow flex flex-none flex-wrap gap-x-8 gap-y-3">
        <section aria-labelledby="h-size">
          <h2 id="h-size" className="mb-2 text-lg font-bold tracking-widest text-primary uppercase">
            2 · Size
          </h2>
          <div id="sizes" role="group" aria-label="Size" aria-disabled={!act} className={cn("row flex flex-wrap gap-2.5", !act && "opacity-45")}>
            {menu?.sizes.map((s) => (
              <button
                key={s.name}
                type="button"
                data-size={s.name}
                aria-pressed={!!act && act.size === s.name}
                onClick={() => onSize(s.name)}
                className={cn("seg size", pill, act?.size === s.name ? pillOn : pillOff)}
              >
                {s.name}
                {s.extraCents > 0 && <small className="ml-2 text-base font-medium opacity-70">+{eur(s.extraCents)}</small>}
              </button>
            ))}
          </div>
        </section>
        <section aria-labelledby="h-mods">
          <h2 id="h-mods" className="mb-2 text-lg font-bold tracking-widest text-primary uppercase">
            3 · Make it yours
          </h2>
          <div id="mods" role="group" aria-label="Extras" aria-disabled={!act} className={cn("row flex flex-wrap gap-2.5", !act && "opacity-45")}>
            {menu?.mods.map((m) => {
              const on = !!act && act.mods.includes(m.name)
              return (
                <button
                  key={m.name}
                  type="button"
                  data-mod={m.name}
                  aria-pressed={on}
                  onClick={() => onMod(m.name)}
                  className={cn("mod", pill, on ? pillOn : pillOff)}
                >
                  {m.name}
                  <small className="ml-2 text-base font-medium opacity-70">+{eur(m.extraCents)}</small>
                </button>
              )
            })}
          </div>
        </section>
      </div>
    </div>
  )
}
