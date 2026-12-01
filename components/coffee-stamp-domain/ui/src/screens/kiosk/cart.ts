import { MAX_COFFEES, type CartState, type Line, type Menu, type Offer } from "./types"

export const first = (n: unknown) => String(n || "").trim().split(/\s+/)[0]

export const keyOf = (l: Pick<Line, "drink" | "size" | "mods">) =>
  [l.drink, l.size, ...[...l.mods].sort()].join("|")

export const coffees = (s: CartState) => s.lines.reduce((a, l) => a + l.qty, 0)
export const activeLine = (s: CartState): Line | null => s.lines[s.active] ?? null

export function unitPrice(menu: Menu, l: Pick<Line, "drink" | "size" | "mods">): number {
  const d = menu.drinks.find((x) => x.name === l.drink)
  if (!d) return 0
  const size = menu.sizes.find((x) => x.name === l.size)?.extraCents ?? 0
  const mods = l.mods.reduce((a, m) => a + (menu.mods.find((x) => x.name === m)?.extraCents ?? 0), 0)
  return d.priceCents + size + mods
}

export function totals(menu: Menu, s: CartState, free: boolean, offer: Offer | undefined) {
  const gross = s.lines.reduce((a, l) => a + unitPrice(menu, l) * l.qty, 0)
  let disc = 0
  if (free && s.lines.length) disc = unitPrice(menu, s.lines[0])
  else if (offer) disc = Math.floor((gross * offer.percentOff) / 100)
  return { gross, disc, net: gross - disc }
}

type Result = CartState | "max" | "empty"

export function addUnit(s: CartState, menu: Menu, drink: string): Result {
  if (coffees(s) >= MAX_COFFEES) return "max"
  const line = { drink, size: menu.sizes[0]?.name || "Regular", mods: [] as string[] }
  const lines = s.lines.map((l) => ({ ...l }))
  const i = lines.findIndex((l) => keyOf(l) === keyOf(line))
  if (i >= 0) {
    lines[i].qty += 1
    return { lines, active: i }
  }
  lines.push({ ...line, qty: 1 })
  return { lines, active: lines.length - 1 }
}

// Size and extras change ONE coffee: the target line splits a unit off when it holds several.
export function editLine(s: CartState, index: number, change: (l: Line) => void): Result {
  if (!s.lines[index]) return "empty"
  return editActive({ ...s, active: index }, change)
}

export function editActive(s: CartState, change: (l: Line) => void): Result {
  const l = activeLine(s)
  if (!l) return "empty"
  const next: Line = { drink: l.drink, size: l.size, mods: [...l.mods], qty: 1 }
  change(next)
  if (keyOf(next) === keyOf(l)) return s
  const lines = s.lines.map((x) => ({ ...x }))
  let active = s.active
  const cur = lines[active]
  const j = lines.findIndex((x, i) => i !== active && keyOf(x) === keyOf(next))
  if (cur.qty === 1) {
    if (j < 0) Object.assign(cur, next)
    else {
      lines[j].qty += 1
      lines.splice(active, 1)
      active = j > active ? j - 1 : j
    }
  } else {
    cur.qty -= 1
    if (j >= 0) {
      lines[j].qty += 1
      active = j
    } else {
      lines.push(next)
      active = lines.length - 1
    }
  }
  return { lines, active }
}

export function bump(s: CartState, i: number, by: 1 | -1): Result {
  if (!s.lines[i]) return s
  if (by === 1 && coffees(s) >= MAX_COFFEES) return "max"
  const lines = s.lines.map((l) => ({ ...l }))
  lines[i].qty += by
  if (lines[i].qty <= 0) return remove({ lines, active: s.active }, i)
  return { lines, active: i }
}

export function remove(s: CartState, i: number): CartState {
  const lines = s.lines.filter((_, k) => k !== i)
  return { lines, active: Math.min(s.active, lines.length - 1) }
}

export function dropGone(s: CartState, menu: Menu): { state: CartState; gone: string[] } {
  const gone: string[] = []
  const lines = s.lines.filter((l) => {
    const ok = menu.drinks.some((d) => d.name === l.drink)
    if (!ok) gone.push(l.drink)
    return ok
  })
  return { state: { lines, active: Math.min(s.active, lines.length - 1) }, gone }
}

// "2026-12-31" -> "31 Dec"
export function shortDate(iso?: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "")
  if (!m) return ""
  return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
}

type PastOrder = { items?: Line[]; drink?: string; size?: string; mods?: string[] }

// A past order as items, from the new shape or the old single-drink one.
export function itemsOf(o: PastOrder, menu: Menu): Line[] {
  const raw = o.items?.length ? o.items : o.drink ? [{ drink: o.drink, size: o.size ?? "", mods: o.mods || [], qty: 1 }] : []
  return raw
    .filter((i) => menu.drinks.some((d) => d.name === i.drink))
    .map((i) => ({
      drink: i.drink,
      size: menu.sizes.some((s) => s.name === i.size) ? i.size : menu.sizes[0]?.name || "Regular",
      mods: (i.mods || []).filter((m) => menu.mods.some((x) => x.name === m)),
      qty: Math.max(1, i.qty || 1),
    }))
}

export function usualPicks(orders: PastOrder[], menu: Menu) {
  const seen = new Set<string>()
  const picks: { items: Line[] }[] = []
  for (const o of orders) {
    const items = itemsOf(o, menu)
    if (!items.length) continue
    const key = items.map((i) => keyOf(i) + "x" + i.qty).sort().join("/")
    if (seen.has(key)) continue
    seen.add(key)
    picks.push({ items })
    if (picks.length === 4) break
  }
  return picks
}
