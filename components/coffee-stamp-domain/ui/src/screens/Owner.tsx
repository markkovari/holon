import { useEffect, useState } from "react"
import { Coffee, LogOut } from "lucide-react"
import { ThemeToggle } from "@/components/ThemeToggle"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ApiError, call } from "@/lib/api"
import { Link, useTitle } from "@/lib/router"
import { StaffGate, useStaff, type Staff, type StaffRole } from "@/lib/staff"
import Customers from "./owner/Customers"
import MenuTab from "./owner/MenuTab"
import Overview from "./owner/Overview"
import Promos from "./owner/Promos"
import StaffTab from "./owner/StaffTab"
import Trends from "./owner/Trends"
import { useReq } from "./owner/util"

const OWNER_ONLY: StaffRole[] = ["owner"]
const TABS = ["Overview", "Trends", "Menu", "Promos", "Customers", "Staff"] as const

/** First run only: creates the owner account, then signs it in. */
function Setup({ staff }: { staff: Staff }) {
  const [open, setOpen] = useState(true)
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  if (!open) return null

  const create = async () => {
    const n = name.trim()
    const e = email.trim()
    if (!n || !e || !password) return staff.setMsg("Fill in your name, email and a password.")
    try {
      await call("/api/staff/bootstrap", { body: { name: n, email: e, password } })
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setOpen(false)
        return staff.setMsg("This shop already has an owner. Sign in above.")
      }
      return staff.setMsg(err instanceof ApiError ? err.message || "Could not create the owner account." : "Could not create the owner account.")
    }
    staff.setMsg("Owner account created. Signing you in…")
    await staff.signIn(e, password)
  }

  return (
    <details id="setup" className="mt-3 border-t pt-4">
      <summary className="cursor-pointer text-sm font-bold text-primary">Set up your shop (first run)</summary>
      <div className="mt-3 flex flex-col gap-3">
        <div className="text-sm text-muted-foreground">Creates the first owner account. Only works while the shop has no owner yet.</div>
        <Input id="setupName" placeholder="Your name" autoComplete="name" className="h-11 rounded-xl" value={name} onChange={(e) => setName(e.target.value)} />
        <Input id="setupEmail" type="email" placeholder="Owner email" className="h-11 rounded-xl" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Input
          id="setupPassword"
          type="password"
          placeholder="Choose a password"
          autoComplete="new-password"
          className="h-11 rounded-xl"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Button id="setupBtn" variant="secondary" size="lg" className="h-11 rounded-xl" onClick={create}>
          Create owner account
        </Button>
      </div>
    </details>
  )
}

export default function Owner() {
  useTitle("Owner — Roast & Ritual")
  const staff = useStaff(OWNER_ONLY)
  const req = useReq(staff)
  const [tab, setTab] = useState<string>("Overview")
  const [shopName, setShopName] = useState("Roast & Ritual Coffee")

  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json())
      .then((c) => c.shopName && setShopName(c.shopName))
      .catch(() => {})
  }, [])

  if (!staff.me) {
    return (
      <StaffGate staff={staff} title="Owner sign-in" blurb="Staff only. Sign in to see how the shop is doing.">
        {!staff.staffOnly && <Setup staff={staff} />}
      </StaffGate>
    )
  }

  return (
    <div className="mx-auto max-w-400 px-4 pt-5 pb-14 sm:px-7">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="grid size-12 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lg">
            <Coffee className="size-6" />
          </div>
          <div>
            <h1 id="shopTitle" className="text-2xl leading-tight font-bold">
              {shopName}
            </h1>
            <p className="text-sm text-muted-foreground">Owner view</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <ThemeToggle />
          <Link id="baristaLink" to="/barista" className="text-sm font-bold text-primary hover:underline">
            Barista view →
          </Link>
          <Badge id="roleBadge" className="role rounded-full px-3.5 py-1.5 text-xs font-extrabold tracking-widest shadow-md">
            OWNER
          </Badge>
          <Button id="signOut" variant="secondary" className="rounded-xl shadow-sm" onClick={staff.signOut}>
            <LogOut /> Sign out
          </Button>
        </div>
      </header>

      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <TabsList className="tabs h-auto flex-wrap justify-start rounded-2xl bg-card p-1.5 shadow-md group-data-horizontal/tabs:h-auto">
          {TABS.map((t) => (
            <TabsTrigger
              key={t}
              id={`tab${t}`}
              value={t}
              onClick={() => setTab(t)} // Radix switches on mousedown; a synthesized click (assistive tech, scripts) must too
              className="h-auto flex-none rounded-xl px-5 py-2.5 text-[15px] font-bold data-active:bg-primary data-active:text-primary-foreground data-active:shadow-md dark:data-active:bg-primary"
            >
              {t}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="Overview" className="text-base">
          <Overview req={req} />
        </TabsContent>
        <TabsContent value="Trends" className="text-base">
          <Trends req={req} />
        </TabsContent>
        <TabsContent value="Menu" className="text-base">
          <MenuTab req={req} />
        </TabsContent>
        <TabsContent value="Promos" className="text-base">
          <Promos req={req} />
        </TabsContent>
        <TabsContent value="Customers" className="text-base">
          <Customers req={req} />
        </TabsContent>
        <TabsContent value="Staff" className="text-base">
          <StaffTab req={req} />
        </TabsContent>
      </Tabs>
    </div>
  )
}
