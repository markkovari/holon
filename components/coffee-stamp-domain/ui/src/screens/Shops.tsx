import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import L from "leaflet"
import "leaflet/dist/leaflet.css"
import {
  Clock,
  Coffee,
  Compass,
  ExternalLink,
  LocateFixed,
  LogIn,
  LogOut,
  MapPin,
  Navigation,
  Search,
  Sparkles,
  Tag,
  User,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { ThemeToggle } from "@/components/ThemeToggle"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { ApiError, call, CUSTOMER_TOKEN_KEY, storedToken, type Json } from "@/lib/api"
import { cn } from "@/lib/utils"

interface ShopDiscount {
  id: string
  title: string
  percentOff: number
  expiresAt: number
  scope: "local" | "global"
}

interface ShopLocation {
  address: string
  neighborhood: string
  city: string
  lat: number | null
  lng: number | null
}

interface ShopEntry {
  slug: string
  name: string
  tagline: string
  location: ShopLocation
  hours: { open: number; close: number; openNow: boolean }
  stampsRequired: number
  distanceKm: number | null
  walkMinutes: number | null
  maxDiscountPercent: number
  discounts: ShopDiscount[]
  signatureDrinks: string[]
  drinkCount: number
  kioskUrl: string
  menuUrl: string
}

interface DiscountSummary {
  id: string
  title: string
  percentOff: number
  scope: "local" | "global"
  shopSlugs: string[]
}

interface ShopsResponse {
  shops: ShopEntry[]
  totalShops: number
  discounts: DiscountSummary[]
  cities: string[]
}

interface UserCoords {
  lat: number
  lng: number
  label: string
}

const AREA_PRESETS: UserCoords[] = [
  { label: "Deák Ferenc tér", lat: 47.4979, lng: 19.0545 },
  { label: "Oktogon", lat: 47.5055, lng: 19.0634 },
  { label: "Buda Castle", lat: 47.4962, lng: 19.0396 },
  { label: "Gellért Square", lat: 47.4841, lng: 19.0532 },
]

function fmtDist(km: number | null): string {
  if (km === null) return ""
  if (km < 1) return `${Math.round(km * 1000)} m`
  return `${km.toFixed(1)} km`
}

function fmtHours(open: number, close: number): string {
  return `${String(open).padStart(2, "0")}:00–${String(close).padStart(2, "0")}:00`
}

function mapsUrl(s: ShopEntry): string {
  if (s.location.lat !== null && s.location.lng !== null) {
    return `https://www.google.com/maps/search/?api=1&query=${s.location.lat},${s.location.lng}`
  }
  const q = [s.name, s.location.address, s.location.city].filter(Boolean).join(", ")
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`
}

function escHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function ShopMap({
  shops,
  userCoords,
  selectedSlug,
  closestSlug,
  onSelect,
}: {
  shops: ShopEntry[]
  userCoords: UserCoords | null
  selectedSlug: string | null
  closestSlug: string | null
  onSelect: (slug: string) => void
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  const layerRef = useRef<L.LayerGroup | null>(null)
  const lastFitKeyRef = useRef<string>("")

  const pinned = useMemo(
    () => shops.filter((s) => s.location.lat !== null && s.location.lng !== null),
    [shops],
  )

  const selectedShop = useMemo(
    () => pinned.find((s) => s.slug === selectedSlug) ?? pinned[0] ?? null,
    [pinned, selectedSlug],
  )

  // Initialize real Leaflet + OpenStreetMap/CARTO Voyager tile map (no API key needed)
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = L.map(containerRef.current, {
      center: [47.4979, 19.0545],
      zoom: 13,
      scrollWheelZoom: false,
      zoomControl: true,
    })
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(map)
    const layer = L.layerGroup().addTo(map)
    mapRef.current = map
    layerRef.current = layer

    return () => {
      map.remove()
      mapRef.current = null
      layerRef.current = null
    }
  }, [])

  // Render café pins, user location dot, and dashed distance line
  useEffect(() => {
    const map = mapRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()

    const boundsPts: L.LatLngExpression[] = []

    if (userCoords) {
      const uPt: L.LatLngExpression = [userCoords.lat, userCoords.lng]
      boundsPts.push(uPt)

      if (selectedShop && selectedShop.location.lat !== null && selectedShop.location.lng !== null) {
        L.polyline([uPt, [selectedShop.location.lat, selectedShop.location.lng]], {
          color: "#2563eb",
          weight: 3,
          dashArray: "7 7",
          opacity: 0.75,
        }).addTo(layer)
      }

      const userIcon = L.divIcon({
        className: "",
        iconSize: [24, 24],
        iconAnchor: [12, 12],
        html: `<div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;">
          <span style="position:absolute;width:26px;height:26px;border-radius:9999px;background:rgba(37,99,235,0.25);"></span>
          <span style="position:relative;width:14px;height:14px;border-radius:9999px;background:#2563eb;border:2.5px solid #ffffff;box-shadow:0 2px 6px rgba(0,0,0,0.3);"></span>
        </div>`,
      })
      L.marker(uPt, { icon: userIcon, zIndexOffset: 500 })
        .bindTooltip(`You (${escHtml(userCoords.label)})`, { direction: "top", offset: [0, -10] })
        .addTo(layer)
    }

    for (const s of pinned) {
      const lat = s.location.lat as number
      const lng = s.location.lng as number
      boundsPts.push([lat, lng])

      const isSelected = selectedShop?.slug === s.slug
      const isClosest = closestSlug === s.slug && userCoords !== null
      const pinBg = isSelected ? "#7c2d12" : isClosest ? "#047857" : "#292524"
      const badgeHtml =
        s.maxDiscountPercent > 0
          ? `<div style="margin-bottom:3px;padding:2px 7px;border-radius:9999px;font-size:10px;font-weight:800;line-height:1.2;white-space:nowrap;box-shadow:0 2px 5px rgba(0,0,0,0.18);background:${
              isSelected ? "#d97706" : "#fef3c7"
            };color:${isSelected ? "#ffffff" : "#92400e"};border:1px solid ${
              isSelected ? "#b45309" : "#f59e0b"
            };">${s.maxDiscountPercent}% OFF</div>`
          : ""
      const label = s.name.length > 22 ? s.name.slice(0, 21) + "…" : s.name
      const pinSize = isSelected ? 32 : 26

      const icon = L.divIcon({
        className: "",
        iconSize: [160, 74],
        iconAnchor: [80, s.maxDiscountPercent > 0 ? 44 : 24],
        html: `<div style="display:flex;flex-direction:column;align-items:center;pointer-events:auto;cursor:pointer;">
          ${badgeHtml}
          <div style="width:${pinSize}px;height:${pinSize}px;border-radius:9999px;background:${pinBg};border:2.5px solid #ffffff;color:#ffffff;display:flex;align-items:center;justify-content:center;font-size:${
            isSelected ? 14 : 12
          }px;box-shadow:0 3px 10px rgba(0,0,0,0.32);${
            isSelected ? "outline:4px solid rgba(124,45,18,0.22);" : ""
          }">☕</div>
          <div class="cafe-pin-label${isSelected ? " selected" : ""}" style="margin-top:3px;padding:2px 7px;border-radius:6px;font-size:10.5px;font-weight:${
            isSelected ? 700 : 600
          };white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,0.16);">${escHtml(label)}</div>
        </div>`,
      })

      const marker = L.marker([lat, lng], {
        icon,
        zIndexOffset: isSelected ? 1000 : isClosest ? 700 : 300,
      }).addTo(layer)
      marker.on("click", () => onSelect(s.slug))
    }

    const fitKey = `${pinned.map((s) => s.slug).join(",")}|${userCoords ? `${userCoords.lat},${userCoords.lng}` : ""}`
    if (boundsPts.length > 0 && fitKey !== lastFitKeyRef.current) {
      lastFitKeyRef.current = fitKey
      if (boundsPts.length === 1) {
        map.setView(boundsPts[0], 15)
      } else {
        map.fitBounds(L.latLngBounds(boundsPts), {
          paddingTopLeft: [84, 68],
          paddingBottomRight: [84, 58],
          maxZoom: 15,
        })
      }
    }
  }, [pinned, userCoords, selectedShop, closestSlug, onSelect])

  // Smoothly pan to selected café when user clicks a card
  useEffect(() => {
    const map = mapRef.current
    if (!map || !selectedShop || selectedShop.location.lat === null || selectedShop.location.lng === null) {
      return
    }
    const target: L.LatLngExpression = [selectedShop.location.lat, selectedShop.location.lng]
    if (!map.getBounds().contains(target)) {
      map.panTo(target, { animate: true })
    }
  }, [selectedShop])

  return (
    <Card className="overflow-hidden border-border/80 bg-card p-0 shadow-sm">
      <div className="relative z-0">
        <div ref={containerRef} className="h-[320px] w-full sm:h-[380px]" />

        {selectedShop && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 bg-card/95 px-4 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-foreground">{selectedShop.name}</span>
                {closestSlug === selectedShop.slug && userCoords && (
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                    Closest café
                  </span>
                )}
                {selectedShop.maxDiscountPercent > 0 && (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900 dark:bg-amber-500/20 dark:text-amber-300">
                    Up to {selectedShop.maxDiscountPercent}% off
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {[selectedShop.location.address, selectedShop.location.neighborhood, selectedShop.location.city]
                  .filter(Boolean)
                  .join(" · ")}
                {selectedShop.distanceKm !== null &&
                  ` · ${fmtDist(selectedShop.distanceKm)} (~${selectedShop.walkMinutes} min walk)`}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <a href={mapsUrl(selectedShop)} target="_blank" rel="noreferrer">
                <Button variant="outline" size="sm" className="gap-1.5">
                  <Navigation className="size-3.5" />
                  Directions
                </Button>
              </a>
              <a href={selectedShop.menuUrl}>
                <Button size="sm" className="gap-1.5">
                  View Menu
                  <ExternalLink className="size-3.5" />
                </Button>
              </a>
            </div>
          </div>
        )}
      </div>
    </Card>
  )
}

export default function Shops() {
  const [data, setData] = useState<ShopsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [locating, setLocating] = useState(false)
  const [userCoords, setUserCoords] = useState<UserCoords | null>(null)
  const [sort, setSort] = useState<"closest" | "discount" | "name">("discount")
  const [query, setQuery] = useState("")
  const [selectedDiscount, setSelectedDiscount] = useState<string>("")
  const [minOff, setMinOff] = useState<number>(0)
  const [openOnly, setOpenOnly] = useState(false)
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null)

  // Customer login state in top bar
  const [token, setToken] = useState(() => storedToken.get(CUSTOMER_TOKEN_KEY))
  const [me, setMe] = useState<Json | null>(null)
  const [card, setCard] = useState<Json | null>(null)
  const [authOpen, setAuthOpen] = useState(false)
  const [authMode, setAuthMode] = useState<"login" | "register">("login")
  const [authName, setAuthName] = useState("")
  const [authEmail, setAuthEmail] = useState("")
  const [authPassword, setAuthPassword] = useState("")
  const [authBusy, setAuthBusy] = useState(false)
  const [authErr, setAuthErr] = useState("")

  const signOut = useCallback(() => {
    storedToken.clear(CUSTOMER_TOKEN_KEY)
    setToken("")
    setMe(null)
    setCard(null)
  }, [])

  const loadAccount = useCallback(
    async (tok: string) => {
      if (!tok) return
      try {
        const [m, c] = await Promise.all([
          call("/api/me", { token: tok }),
          call("/api/me/card", { token: tok }).catch(() => null),
        ])
        setMe(m)
        setCard(c)
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          signOut()
        }
      }
    },
    [signOut],
  )

  useEffect(() => {
    if (token) void loadAccount(token)
  }, [token, loadAccount])

  const submitAuth = async (e: React.FormEvent) => {
    e.preventDefault()
    setAuthErr("")
    setAuthBusy(true)
    try {
      if (authMode === "register") {
        await call("/api/register", {
          method: "POST",
          body: { name: authName.trim(), email: authEmail.trim(), password: authPassword },
        })
        toast.success("Account created!")
      }
      const res = await call<{ access_token: string }>("/api/login", {
        method: "POST",
        body: { email: authEmail.trim(), password: authPassword },
      })
      storedToken.set(CUSTOMER_TOKEN_KEY, res.access_token)
      setToken(res.access_token)
      setAuthOpen(false)
      setAuthPassword("")
      toast.success("Signed in!")
    } catch (ex) {
      setAuthErr(ex instanceof Error ? ex.message : "Could not sign in")
    } finally {
      setAuthBusy(false)
    }
  }

  useEffect(() => {
    document.title = "Find a Café & Active Deals"
  }, [])

  const fetchShops = useCallback(async () => {
    const params = new URLSearchParams()
    if (userCoords) {
      params.set("lat", String(userCoords.lat))
      params.set("lng", String(userCoords.lng))
    }
    params.set("sort", sort)
    if (query.trim()) params.set("q", query.trim())
    if (selectedDiscount) params.set("discount", selectedDiscount)
    if (minOff > 0) params.set("minOff", String(minOff))
    if (openOnly) params.set("openOnly", "1")

    try {
      const res = await fetch(`/api/shops?${params.toString()}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as ShopsResponse
      setData(json)
      setSelectedSlug((prev) => {
        if (prev && json.shops.some((s) => s.slug === prev)) return prev
        return json.shops[0]?.slug ?? null
      })
    } catch {
      toast.error("Could not load coffee shop locations")
    } finally {
      setLoading(false)
    }
  }, [userCoords, sort, query, selectedDiscount, minOff, openOnly])

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchShops()
    }, 120)
    return () => clearTimeout(timer)
  }, [fetchShops])

  const useMyLocation = () => {
    if (!("geolocation" in navigator)) {
      toast("Geolocation unavailable — pick an area below instead")
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setUserCoords({
          lat: Number(pos.coords.latitude.toFixed(5)),
          lng: Number(pos.coords.longitude.toFixed(5)),
          label: "Your GPS location",
        })
        setSort("closest")
        setLocating(false)
        toast.success("Sorted by closest coffee shop")
      },
      () => {
        setLocating(false)
        toast("Location permission denied — try one of the area buttons below")
      },
      { enableHighAccuracy: false, timeout: 8000 },
    )
  }

  const pickPreset = (preset: UserCoords) => {
    setUserCoords(preset)
    setSort("closest")
  }

  const clearLocation = () => {
    setUserCoords(null)
    if (sort === "closest") setSort("discount")
  }

  const clearAllFilters = () => {
    setQuery("")
    setSelectedDiscount("")
    setMinOff(0)
    setOpenOnly(false)
  }

  const shops = data?.shops ?? []
  const allDiscounts = data?.discounts ?? []
  const closestSlug = useMemo(() => {
    if (!userCoords) return null
    let best: ShopEntry | null = null
    for (const s of shops) {
      if (s.distanceKm === null) continue
      if (!best || (best.distanceKm !== null && s.distanceKm < best.distanceKm)) best = s
    }
    return best?.slug ?? null
  }, [shops, userCoords])

  const hasActiveFilters = Boolean(query.trim() || selectedDiscount || minOff > 0 || openOnly)
  const stampsNeed = Number(card?.stampsRequired || 8)
  const stampsHave = Math.min(Number(card?.global?.stamps ?? card?.card?.stamps ?? 0), stampsNeed)
  const vouchersCount = Number(
    card?.global?.vouchers ??
      Math.max(0, Number(card?.card?.freeCoffeesEarned || 0) - Number(card?.card?.freeCoffeesRedeemed || 0)),
  )

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-[1200] border-b border-border/70 bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <a href="/" className="flex items-center gap-2.5">
            <div className="flex size-9 items-center justify-center rounded-xl bg-amber-900 text-amber-50 dark:bg-amber-500/20 dark:text-amber-300">
              <Compass className="size-5" />
            </div>
            <div>
              <h1 className="text-base font-bold leading-tight">Café Finder &amp; Deals</h1>
              <p className="text-xs text-muted-foreground">
                Find nearby cafés, active discounts, and today&apos;s menu
              </p>
            </div>
          </a>

          <div className="flex flex-wrap items-center gap-2">
            <ThemeToggle />
            {me ? (
              <>
                <a href="/me">
                  <Button variant="outline" size="sm" className="gap-1.5 border-amber-300 bg-amber-50/70 text-amber-950 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200 dark:hover:bg-amber-500/25">
                    <User className="size-3.5" />
                    <span className="font-bold">{String(me.name || "Passport")}</span>
                    <span className="rounded-full bg-amber-900 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-50 dark:bg-amber-400 dark:text-stone-950">
                      {vouchersCount > 0 ? `${vouchersCount} free` : `${stampsHave}/${stampsNeed} ★`}
                    </span>
                  </Button>
                </a>
                <Button variant="ghost" size="sm" onClick={signOut} title="Sign out" className="px-2 text-muted-foreground">
                  <LogOut className="size-4" />
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant={authOpen ? "secondary" : "default"}
                size="sm"
                onClick={() => setAuthOpen((v) => !v)}
                className="gap-1.5"
              >
                <LogIn className="size-3.5" />
                Sign in
              </Button>
            )}
          </div>
        </div>

        {/* Collapsible top sign-in / register drawer */}
        {authOpen && !me && (
          <div className="border-t border-border/70 bg-card/95">
            <div className="mx-auto max-w-5xl px-4 py-4 sm:px-6">
              <form onSubmit={submitAuth} className="flex flex-wrap items-center gap-2.5">
                <div className="flex rounded-lg bg-muted p-0.5 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode("login")
                      setAuthErr("")
                    }}
                    className={cn(
                      "rounded-md px-2.5 py-1.5 transition",
                      authMode === "login" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground",
                    )}
                  >
                    Sign in
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode("register")
                      setAuthErr("")
                    }}
                    className={cn(
                      "rounded-md px-2.5 py-1.5 transition",
                      authMode === "register" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground",
                    )}
                  >
                    Create account
                  </button>
                </div>

                {authMode === "register" && (
                  <Input
                    placeholder="Your name"
                    value={authName}
                    onChange={(e) => setAuthName(e.target.value)}
                    required
                    className="h-9 w-40 text-sm"
                  />
                )}
                <Input
                  type="email"
                  placeholder="Email"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  required
                  className="h-9 w-52 text-sm"
                />
                <Input
                  type="password"
                  placeholder="Password"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  required
                  className="h-9 w-44 text-sm"
                />
                <Button type="submit" size="sm" disabled={authBusy} className="gap-1.5">
                  <Sparkles className="size-3.5" />
                  {authMode === "register" ? "Join Passport" : "Sign in"}
                </Button>
                <button
                  type="button"
                  onClick={() => setAuthOpen(false)}
                  className="ml-auto rounded-md p-1 text-muted-foreground hover:bg-muted"
                  aria-label="Close sign in"
                >
                  <X className="size-4" />
                </button>
              </form>
              {authErr && <p className="mt-2 text-xs font-semibold text-destructive">{authErr}</p>}
            </div>
          </div>
        )}
      </header>

      <main className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6">
        {/* Location Bar */}
        <Card className="border-border/80 bg-card p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant={userCoords?.label === "Your GPS location" ? "default" : "outline"}
                size="sm"
                onClick={useMyLocation}
                disabled={locating}
                className="gap-1.5"
              >
                <LocateFixed className="size-4" />
                {locating ? "Locating…" : "Use my location"}
              </Button>
              <span className="text-xs text-muted-foreground">or jump to:</span>
              {AREA_PRESETS.map((p) => {
                const active = userCoords?.label === p.label
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => pickPreset(p)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition",
                      active
                        ? "border-blue-600 bg-blue-600 text-white"
                        : "border-border bg-background text-foreground hover:bg-muted",
                    )}
                  >
                    {p.label}
                  </button>
                )
              })}
            </div>

            {userCoords && (
              <button
                type="button"
                onClick={clearLocation}
                className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-800 hover:bg-blue-100 dark:bg-blue-500/20 dark:text-blue-200 dark:hover:bg-blue-500/30"
              >
                <MapPin className="size-3" />
                {userCoords.label}
                <X className="size-3" />
              </button>
            )}
          </div>
        </Card>

        {/* Interactive Map */}
        <ShopMap
          shops={shops}
          userCoords={userCoords}
          selectedSlug={selectedSlug}
          closestSlug={closestSlug}
          onSelect={(slug) => setSelectedSlug(slug)}
        />

        {/* Discount Explorer Strip */}
        <Card className="border-border/80 bg-card p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Tag className="size-4 text-amber-800 dark:text-amber-400" />
              <h2 className="text-sm font-bold">Where are the discounts?</h2>
              <span className="text-xs text-muted-foreground">
                Tap a deal to see which cafés honor it
              </span>
            </div>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="text-xs font-medium text-amber-800 hover:underline dark:text-amber-400"
              >
                Reset filters
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedDiscount("")
                setMinOff(0)
              }}
              className={cn(
                "rounded-full border px-3 py-1.5 text-xs font-semibold transition",
                !selectedDiscount && minOff === 0
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background hover:bg-muted",
              )}
            >
              All cafés ({data?.totalShops ?? shops.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedDiscount("")
                setMinOff((m) => (m === 1 ? 0 : 1))
              }}
              className={cn(
                "rounded-full border px-3 py-1.5 text-xs font-semibold transition",
                !selectedDiscount && minOff === 1
                  ? "border-amber-700 bg-amber-700 text-white dark:border-amber-500 dark:bg-amber-500 dark:text-stone-950"
                  : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200 dark:hover:bg-amber-500/25",
              )}
            >
              Any active discount
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedDiscount("")
                setMinOff((m) => (m === 20 ? 0 : 20))
              }}
              className={cn(
                "rounded-full border px-3 py-1.5 text-xs font-semibold transition",
                !selectedDiscount && minOff === 20
                  ? "border-amber-700 bg-amber-700 text-white dark:border-amber-500 dark:bg-amber-500 dark:text-stone-950"
                  : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200 dark:hover:bg-amber-500/25",
              )}
            >
              20%+ off
            </button>

            {allDiscounts.map((d) => {
              const active = selectedDiscount === d.title
              return (
                <button
                  key={`${d.scope}-${d.id}`}
                  type="button"
                  onClick={() => {
                    setMinOff(0)
                    setSelectedDiscount((cur) => (cur === d.title ? "" : d.title))
                  }}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition",
                    active
                      ? "border-emerald-700 bg-emerald-700 text-white dark:border-emerald-500 dark:bg-emerald-500 dark:text-stone-950"
                      : d.scope === "global"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200 dark:hover:bg-emerald-500/25"
                        : "border-border bg-background text-foreground hover:bg-muted",
                  )}
                >
                  <span className="font-extrabold">{d.percentOff}%</span>
                  <span>{d.title}</span>
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.5 text-[10px]",
                      active ? "bg-white/20 text-current" : "bg-muted text-muted-foreground",
                    )}
                  >
                    {d.scope === "global"
                      ? "All cafés"
                      : `${d.shopSlugs.length} ${d.shopSlugs.length === 1 ? "café" : "cafés"}`}
                  </span>
                </button>
              )
            })}
          </div>

          {/* Search + Sort + Open now */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <div className="relative flex-1 min-w-[210px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search café, street, neighborhood, drink, or discount…"
                className="h-9 pl-9 text-sm"
              />
            </div>

            <button
              type="button"
              onClick={() => setOpenOnly((v) => !v)}
              className={cn(
                "inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-semibold transition",
                openOnly
                  ? "border-emerald-700 bg-emerald-700 text-white"
                  : "border-border bg-background text-foreground hover:bg-muted",
              )}
            >
              <Clock className="size-3.5" />
              Open now
            </button>

            <div className="inline-flex rounded-md border border-border bg-muted/50 p-0.5 text-xs font-semibold">
              <button
                type="button"
                disabled={!userCoords}
                onClick={() => setSort("closest")}
                title={userCoords ? "Sort by closest" : "Set a location above to sort by distance"}
                className={cn(
                  "rounded px-2.5 py-1 transition",
                  sort === "closest" && userCoords
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground disabled:opacity-40",
                )}
              >
                Closest
              </button>
              <button
                type="button"
                onClick={() => setSort("discount")}
                className={cn(
                  "rounded px-2.5 py-1 transition",
                  sort === "discount"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Biggest deal
              </button>
              <button
                type="button"
                onClick={() => setSort("name")}
                className={cn(
                  "rounded px-2.5 py-1 transition",
                  sort === "name"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                A–Z
              </button>
            </div>
          </div>
        </Card>

        {/* Results Grid */}
        {loading ? (
          <div className="py-12 text-center text-sm text-muted-foreground">Loading cafés…</div>
        ) : shops.length === 0 ? (
          <Card className="p-10 text-center">
            <p className="font-semibold">No coffee shops match those filters.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Try clearing a discount or open-now filter to see all cafés in the network.
            </p>
            <Button variant="outline" size="sm" className="mt-4" onClick={clearAllFilters}>
              Show all cafés
            </Button>
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {shops.map((s) => {
              const isClosest = closestSlug === s.slug && userCoords !== null
              const isSelected = selectedSlug === s.slug
              return (
                <Card
                  key={s.slug}
                  onClick={() => setSelectedSlug(s.slug)}
                  className={cn(
                    "flex cursor-pointer flex-col justify-between gap-4 border p-5 transition",
                    isSelected
                      ? "border-primary/70 bg-card ring-2 ring-primary/20 shadow-md"
                      : "border-border/80 bg-card hover:border-primary/40 shadow-sm",
                  )}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-lg font-bold leading-snug">{s.name}</h3>
                          {isClosest && (
                            <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                              #1 Closest
                            </span>
                          )}
                        </div>
                        {s.tagline && (
                          <p className="mt-0.5 text-xs text-muted-foreground">{s.tagline}</p>
                        )}
                      </div>

                      <div className="flex shrink-0 flex-col items-end gap-1">
                        {s.distanceKm !== null && (
                          <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-bold text-blue-800 dark:bg-blue-500/20 dark:text-blue-200">
                            {fmtDist(s.distanceKm)} · {s.walkMinutes}m walk
                          </span>
                        )}
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                            s.hours.openNow
                              ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
                              : "bg-muted text-muted-foreground",
                          )}
                        >
                          {s.hours.openNow ? "Open" : "Closed"} · {fmtHours(s.hours.open, s.hours.close)}
                        </span>
                      </div>
                    </div>

                    {/* Address */}
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <MapPin className="size-3.5 shrink-0 text-amber-800 dark:text-amber-400" />
                      <span>
                        {[s.location.address, s.location.neighborhood, s.location.city]
                          .filter(Boolean)
                          .join(" · ") || "Location details coming soon"}
                      </span>
                    </div>

                    {/* Active Discounts */}
                    {s.discounts.length > 0 ? (
                      <div className="space-y-1.5 rounded-xl border border-amber-200/80 bg-amber-50/60 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-amber-900 dark:text-amber-300">
                          Active discounts here
                        </div>
                        {s.discounts.map((d) => (
                          <div
                            key={`${s.slug}-${d.scope}-${d.id}`}
                            className="flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="font-semibold text-foreground">{d.title}</span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span
                                className={cn(
                                  "rounded-full px-2 py-0.5 text-[10px] font-semibold",
                                  d.scope === "global"
                                    ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
                                    : "bg-amber-200/80 text-amber-950 dark:bg-amber-500/25 dark:text-amber-200",
                                )}
                              >
                                {d.scope === "global" ? "All cafés" : "Shop exclusive"}
                              </span>
                              <span className="rounded-md bg-amber-800 px-1.5 py-0.5 text-[11px] font-extrabold text-white dark:bg-amber-500 dark:text-stone-950">
                                {d.percentOff}% OFF
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="rounded-xl border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                        Loyalty stamps active — collect {s.stampsRequired} stamps for a free coffee
                      </div>
                    )}

                    {/* Signature drinks & stamp rate */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] font-semibold text-foreground/80">
                        {s.stampsRequired} stamps = 1 free
                      </span>
                      {s.signatureDrinks.map((drink) => (
                        <span
                          key={drink}
                          className="rounded-md border border-border/70 bg-background px-2 py-0.5 text-[11px] text-muted-foreground"
                        >
                          {drink}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
                    <a
                      href={mapsUrl(s)}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted"
                    >
                      <Navigation className="size-3.5" />
                      Directions
                    </a>
                    <a href={s.menuUrl} onClick={(e) => e.stopPropagation()}>
                      <Button size="sm" className="gap-1.5">
                        <Coffee className="size-3.5" />
                        View Menu ({s.drinkCount})
                      </Button>
                    </a>
                  </div>
                </Card>
              )
            })}
          </div>
        )}
      </main>
    </div>
  )
}
