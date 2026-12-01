import { useRef, useState } from "react"
import { Coffee, ExternalLink, Leaf, Share2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import type { Json } from "@/lib/api"
import { cn } from "@/lib/utils"
import { useConfirm } from "./Confirm"
import { Field, Muted, Panel } from "./Panel"
import { Segmented } from "./Segmented"
import { money, pad2, usePoll, type Req } from "./util"

const STATE_RANK: Record<string, number> = { "in-season": 0, active: 1, upcoming: 2, hidden: 3, ended: 4 }
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

const CHIP_TINT: Record<string, string> = {
  active: "bg-emerald-500/15 text-emerald-700",
  "in-season": "bg-amber-500/20 text-amber-800",
  upcoming: "bg-sky-500/15 text-sky-700",
  "hidden-c": "bg-muted text-muted-foreground",
  ended: "bg-muted text-muted-foreground",
}

function fmtDay(iso?: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "")
  if (!m) return ""
  const y = Number(m[1])
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}${y === new Date().getFullYear() ? "" : " " + y}`
}

function MChip({ kind, children }: { kind: string; children: React.ReactNode }) {
  return <span className={cn("mchip ml-2.5 inline-block rounded-full px-2.5 py-0.5 align-middle text-xs font-extrabold whitespace-nowrap", kind, CHIP_TINT[kind])}>{children}</span>
}

function StateChip({ it }: { it: Json }) {
  switch (it.state) {
    case "in-season":
      return <MChip kind="in-season">🍂 Seasonal{it.to ? " · until " + fmtDay(it.to) : ""}</MChip>
    case "upcoming":
      return <MChip kind="upcoming">Starts {fmtDay(it.from)}</MChip>
    case "ended":
      return <MChip kind="ended">Season ended {fmtDay(it.to)}</MChip>
    case "hidden":
      return <MChip kind="hidden-c">Hidden</MChip>
    default:
      return <MChip kind="active">On the menu</MChip>
  }
}

function currentTenantSlug(): string {
  const m = /(?:^|;\s*)cf_tenant=([^;]+)/.exec(document.cookie || "")
  return m ? decodeURIComponent(m[1]) : "default"
}

const isoDay = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`

function seasonDates(kind: string): [string, string] {
  const now = new Date()
  const y = now.getFullYear()
  const m = now.getMonth()
  let from: Date
  let to: Date
  if (kind === "month") {
    from = new Date(y, m, 1)
    to = new Date(y, m + 1, 0)
  } else if (kind === "30") {
    from = now
    to = new Date(y, m, now.getDate() + 29)
  } else if (m <= 1) {
    from = now
    to = new Date(y, 2, 0) // already winter: today to the end of February
  } else {
    from = new Date(y, 11, 1)
    to = new Date(y + 1, 2, 0) // the coming Dec–Feb
  }
  return [isoDay(from), isoDay(to)]
}

interface Form {
  name: string
  desc: string
  price: string
  category: string
  seasonal: boolean
  from: string
  to: string
}
const EMPTY: Form = { name: "", desc: "", price: "", category: "", seasonal: false, from: "", to: "" }

export default function MenuTab({ req }: { req: Req }) {
  const [items, setItems] = useState<Json[]>([])
  const [form, setForm] = useState<Form>(EMPTY)
  const [editId, setEditId] = useState<string | null>(null)
  const [sharePath, setSharePath] = useState<string>(() => `/menu/${currentTenantSlug()}.html`)
  const [msg, setMsg] = useState<{ text: string; ok: boolean }>({ text: "", ok: false })
  const [ask, confirmNode] = useConfirm()
  const nameRef = useRef<HTMLInputElement>(null)

  const patch = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }))
  const say = (text: string, ok = false) => setMsg({ text, ok })

  const load = async () => {
    const [r, sr] = await Promise.all([req("/api/menu/all"), req("/api/menu/share").catch(() => null)])
    if (sr && sr.ok && sr.d?.path) setSharePath(sr.d.path)
    if (!r.ok) {
      setItems([])
      return say(r.status === 403 ? "The menu is for owners only." : "Could not load the menu. Try again.")
    }
    setItems((r.d && r.d.items) || [])
  }
  usePoll(load, 10000)

  const reset = () => {
    setEditId(null)
    setForm(EMPTY)
    say("")
  }

  const edit = (id: string) => {
    const it = items.find((x) => x.id === id)
    if (!it) return
    setEditId(id)
    setForm({
      name: it.name || "",
      desc: it.description || "",
      price: money(it.priceCents),
      category: it.category || "",
      seasonal: !!it.seasonal,
      from: it.from || "",
      to: it.to || "",
    })
    say("")
    nameRef.current?.focus()
  }

  const save = async () => {
    const name = form.name.trim()
    const price = Number(form.price.trim().replace(",", "."))
    if (!name) return say("Give the coffee a name.")
    if (!isFinite(price) || price <= 0) return say("Enter a price, like 4.50.")
    const seasonal = form.seasonal
    const from = seasonal ? form.from || null : null
    const to = seasonal ? form.to || null : null
    if (from && to && from > to) return say("The season must start before it ends.")
    const body = {
      name,
      description: form.desc.trim(),
      priceCents: Math.round(price * 100),
      category: form.category.trim() || "Coffee",
      seasonal,
      from,
      to,
    }
    const editing = editId
    const r = await req(editing ? `/api/menu/${editing}` : "/api/menu", { method: "POST", body })
    if (!r.ok) return say(r.status === 409 ? "That name is already on the menu." : r.d.error || "Could not save that coffee.")
    toast(editing ? `${name} updated` : `${name} added to the menu`)
    reset()
    say(editing ? `Saved ${name}.` : `${name} is on the menu.`, true)
    await load()
  }

  const toggle = async (id: string) => {
    const it = items.find((x) => x.id === id)
    if (!it) return
    const hide = !(it.active === false || it.state === "hidden")
    const r = await req(`/api/menu/${id}`, { method: "POST", body: { active: !hide } })
    if (!r.ok) return toast(r.d.error || "Could not change that coffee")
    toast(hide ? `${it.name} hidden from the kiosk` : `${it.name} is back on the menu`)
    await load()
  }

  const remove = async (id: string) => {
    const it = items.find((x) => x.id === id)
    if (!it) return
    if (!(await ask(`Delete ${it.name}? Orders already placed keep their prices.`, "Delete"))) return
    const r = await req(`/api/menu/${id}/delete`, { method: "POST", body: {} })
    if (!r.ok) return toast(r.d.error || "Could not delete that coffee")
    if (editId === id) reset()
    toast(`${it.name} deleted`)
    await load()
  }

  const groups: Record<string, Json[]> = {}
  items.forEach((it) => (groups[it.category || "Coffee"] ||= []).push(it))
  const cats = Object.keys(groups).sort((a, b) => a.localeCompare(b))
  const known = Array.from(new Set(["Coffee", ...items.map((i) => i.category).filter(Boolean)]))

  return (
    <section id="viewMenu" className="grid items-start gap-4 lg:grid-cols-[minmax(340px,440px)_1fr]">
      <Panel title={<span id="menuFormTitle">{editId ? `Edit ${form.name || "coffee"}` : "Add a coffee"}</span>} className="menu-form">
        <div className="flex flex-col gap-3.5">
          <Field label="Name" htmlFor="menuName">
            <Input
              id="menuName"
              ref={nameRef}
              maxLength={60}
              placeholder="e.g. Pumpkin Spice Latte"
              autoComplete="off"
              className="h-11 rounded-xl"
              value={form.name}
              onChange={(e) => patch({ name: e.target.value })}
              onKeyDown={(e) => e.key === "Enter" && document.getElementById("menuPrice")?.focus()}
            />
          </Field>
          <Field label={<>Description <span className="font-medium tracking-normal normal-case">(optional)</span></>} htmlFor="menuDesc">
            <Textarea
              id="menuDesc"
              maxLength={200}
              placeholder="A line customers will see on the kiosk"
              className="min-h-16 rounded-xl"
              value={form.desc}
              onChange={(e) => patch({ desc: e.target.value })}
            />
          </Field>
          <div className="flex items-end gap-3">
            <Field label="Price" htmlFor="menuPrice" className="min-w-0 flex-1">
              <div className="price-in relative">
                <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 font-bold text-muted-foreground">€</span>
                <Input
                  id="menuPrice"
                  inputMode="decimal"
                  placeholder="4.50"
                  autoComplete="off"
                  className="h-11 rounded-xl pl-8"
                  value={form.price}
                  onChange={(e) => patch({ price: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && save()}
                />
              </div>
            </Field>
            <Field label="Category" htmlFor="menuCategory" className="min-w-0 flex-[1.3]">
              <Input
                id="menuCategory"
                list="menuCategories"
                placeholder="Coffee"
                autoComplete="off"
                className="h-11 rounded-xl"
                value={form.category}
                onChange={(e) => patch({ category: e.target.value })}
              />
              <datalist id="menuCategories">
                {known.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </Field>
          </div>

          <label htmlFor="menuSeasonal" className="check flex cursor-pointer items-center gap-3 rounded-2xl border bg-secondary/50 px-3.5 py-3 font-bold shadow-sm select-none">
            <Checkbox
              id="menuSeasonal"
              checked={form.seasonal}
              onCheckedChange={(v) => {
                const on = v === true
                if (on && !form.from && !form.to) {
                  const [from, to] = seasonDates("30")
                  patch({ seasonal: true, from, to })
                } else patch({ seasonal: on })
              }}
              className="size-5 rounded-md"
            />
            <span>
              <Leaf className="mr-1 inline size-4 text-amber-700" /> Seasonal
              <small className="block text-xs font-medium text-muted-foreground">Only on the menu between two dates</small>
            </span>
          </label>

          {form.seasonal && (
            <div id="menuSeasonBox" className="flex flex-col gap-3 rounded-2xl border border-dashed border-amber-500/60 bg-amber-500/5 p-3.5">
              <div className="flex flex-wrap items-end gap-3">
                <Field label="From" htmlFor="menuFrom">
                  <Input id="menuFrom" type="date" className="h-11 rounded-xl" value={form.from} onChange={(e) => patch({ from: e.target.value })} />
                </Field>
                <Field label="Until" htmlFor="menuTo">
                  <Input id="menuTo" type="date" className="h-11 rounded-xl" value={form.to} onChange={(e) => patch({ to: e.target.value })} />
                </Field>
              </div>
              <Segmented
                label="Quick dates"
                dataAttr="data-fill"
                size="sm"
                className="self-start"
                value=""
                items={[
                  { v: "month", label: "This month" },
                  { v: "30", label: "Next 30 days" },
                  { v: "winter", label: "Winter (Dec–Feb)" },
                ]}
                onChange={(v) => {
                  const [from, to] = seasonDates(String(v))
                  patch({ from, to })
                }}
              />
              <Muted>Leave a date empty for an open end. Outside these dates the coffee disappears from the kiosk by itself.</Muted>
            </div>
          )}

          <div className="btns flex flex-wrap gap-2.5">
            <Button id="menuSave" size="lg" className="h-11 rounded-xl px-6 shadow-md" onClick={save}>
              {editId ? "Save changes" : "Add to menu"}
            </Button>
            {editId && (
              <Button id="menuCancel" variant="secondary" size="lg" className="h-11 rounded-xl" onClick={reset}>
                Cancel
              </Button>
            )}
          </div>
          <div id="menuMsg" role="status" className={cn("min-h-5 text-sm", msg.ok ? "ok text-emerald-700" : "text-destructive")}>
            {msg.text}
          </div>
        </div>
      </Panel>

      <Panel
        title={
          <>
            On your menu <Muted id="menuCount">{items.length ? `${items.length} item${items.length === 1 ? "" : "s"}` : ""}</Muted>
          </>
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            <div className="menu-legend flex flex-wrap items-center gap-1 text-xs" aria-label="Legend">
              <MChip kind="active">On the menu</MChip>
              <MChip kind="in-season">🍂 Seasonal · in season</MChip>
              <MChip kind="upcoming">Starts soon</MChip>
              <MChip kind="hidden-c">Hidden / ended</MChip>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="rounded-lg"
              onClick={async () => {
                const url = `${location.origin}${sharePath}`
                try {
                  await navigator.clipboard?.writeText(url)
                  toast("Shareable menu link copied")
                } catch {
                  toast(url)
                }
              }}
            >
              <Share2 className="mr-1.5 size-3.5" />
              Share menu
            </Button>
            <Button asChild variant="outline" size="sm" className="rounded-lg">
              <a href={sharePath} target="_blank" rel="noreferrer">
                <ExternalLink className="mr-1.5 size-3.5" />
                View
              </a>
            </Button>
          </div>
        }
      >
        <div id="menuList" className="flex flex-col gap-5">
          {cats.map((cat) => {
            const list = groups[cat]
              .slice()
              .sort((a, b) => (STATE_RANK[a.state] ?? 1) - (STATE_RANK[b.state] ?? 1) || String(a.name).localeCompare(String(b.name)))
            return (
              <div key={cat} className="menuGroup" data-category={cat}>
                <h3 className="mb-3 flex items-baseline gap-2.5 border-b pb-2 text-sm font-semibold text-primary">
                  {cat} <small className="text-xs font-semibold text-muted-foreground">{list.length}</small>
                </h3>
                <div className="flex flex-col gap-2.5">
                  {list.map((it) => (
                    <div
                      key={it.id}
                      className={cn(
                        "menuItem grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 rounded-2xl border bg-card px-4 py-3.5 shadow-sm transition-shadow hover:shadow-md xl:grid-cols-[1fr_auto_auto]",
                        it.state === "in-season" && "border-amber-500/60 bg-gradient-to-br from-amber-500/10 to-card",
                        (it.state === "hidden" || it.state === "ended") && "opacity-60",
                        editId === it.id && "editing ring-2 ring-ring",
                      )}
                      data-id={it.id}
                      data-state={it.state}
                    >
                      <div>
                        <div>
                          <span className="mi-name text-lg font-extrabold">{it.name}</span>
                          <StateChip it={it} />
                        </div>
                        {it.description && <div className="mi-desc mt-1 text-sm leading-snug text-muted-foreground">{it.description}</div>}
                      </div>
                      <div className="mi-price text-2xl font-black text-primary tabular-nums">€{money(it.priceCents)}</div>
                      <div className="mi-actions col-span-full flex flex-wrap gap-2 xl:col-span-1 xl:justify-end">
                        <Button variant="secondary" size="sm" className="menuEdit rounded-lg" onClick={() => edit(it.id)}>
                          Edit
                        </Button>
                        <Button variant="secondary" size="sm" className="menuHide rounded-lg" onClick={() => toggle(it.id)}>
                          {it.active === false || it.state === "hidden" ? "Show" : "Hide"}
                        </Button>
                        <Button variant="outline" size="sm" className="menuDelete rounded-lg border-destructive/50 text-destructive hover:bg-destructive/10" onClick={() => remove(it.id)}>
                          Delete
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
        {items.length === 0 && (
          <div id="menuEmpty" className="empty px-5 py-8 text-center">
            <Coffee className="mx-auto mb-2 size-10 text-muted-foreground" />
            <p className="mx-auto max-w-md text-muted-foreground">Nothing on the menu yet. Add your first coffee on the left, then try a seasonal one.</p>
          </div>
        )}
      </Panel>
      {confirmNode}
    </section>
  )
}
