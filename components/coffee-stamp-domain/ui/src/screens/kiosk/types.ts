export interface Drink {
  name: string
  description?: string
  category?: string
  priceCents: number
  seasonal?: boolean
  until?: string
}
export interface Priced {
  name: string
  extraCents: number
}
export interface Menu {
  drinks: Drink[]
  sizes: Priced[]
  mods: Priced[]
}
export interface Line {
  drink: string
  size: string
  mods: string[]
  qty: number
}
export interface CartState {
  lines: Line[]
  active: number
}
export interface Offer {
  id: string
  title: string
  percentOff: number
  scope?: string
}
export interface Bind {
  id: string
  qrSvg?: string
  ttlSecs?: number
}
export interface Order {
  id: string
  orderNumber: number
  items?: Array<{ drink: string; size?: string; mods?: string[]; qty?: number }>
  status?: string
  purchaseApprovedAt?: number | null
  boundTo?: string | null
  chargeCents?: number
  freeCoffee?: boolean
  customerName?: string
}

export const MAX_COFFEES = 12
export const emptyCart: CartState = { lines: [], active: -1 }
