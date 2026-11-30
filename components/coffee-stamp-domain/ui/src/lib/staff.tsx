import { useCallback, useEffect, useState } from "react"
import { Coffee } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { ApiError, call, STAFF_TOKEN_KEY, storedToken, type Json } from "@/lib/api"

export type StaffRole = "owner" | "barista"

export const roleOf = (me: Json): string =>
  me.role || (me.roles || []).find((r: string) => r === "owner" || r === "barista") || ""

export interface Staff {
  token: string
  me: Json | null
  role: string
  /** Gate message: why the user is looking at the sign-in. */
  msg: string
  /** True when signed in as a customer: the gate offers sign out instead of sign in. */
  staffOnly: boolean
  signIn(email: string, password: string): Promise<boolean>
  signOut(): void
  /** Authenticated call; a 401 drops the session back to the gate. */
  api<T = Json>(path: string, opts?: { method?: string; body?: unknown }): Promise<T>
  setMsg(m: string): void
  setToken(t: string): Promise<void>
}

/** Staff session shared by the barista and owner screens: one token key, one gate. */
export function useStaff(allowed: StaffRole[]): Staff {
  const [token, setTokenState] = useState(() => storedToken.get(STAFF_TOKEN_KEY))
  const [me, setMe] = useState<Json | null>(null)
  const [msg, setMsg] = useState("")
  const [staffOnly, setStaffOnly] = useState(false)

  const drop = useCallback((message: string, keepToken = false) => {
    if (!keepToken) {
      storedToken.clear(STAFF_TOKEN_KEY)
      setTokenState("")
    }
    setMe(null)
    setStaffOnly(keepToken)
    setMsg(message)
  }, [])

  const enter = useCallback(
    async (t: string) => {
      try {
        const m = await call("/api/me", { token: t })
        if (!allowed.includes(roleOf(m) as StaffRole)) {
          drop("This screen is for staff only. Your account is a customer account.", true)
          return
        }
        setMe(m)
        setMsg("")
        setStaffOnly(false)
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) drop("Your session ended. Please sign in again.")
        else drop("Could not load your account.", true)
      }
    },
    [allowed, drop],
  )

  const setToken = useCallback(
    async (t: string) => {
      storedToken.set(STAFF_TOKEN_KEY, t)
      setTokenState(t)
      await enter(t)
    },
    [enter],
  )

  useEffect(() => {
    if (token) void enter(token)
    // once, on mount: later token changes go through setToken
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const api = useCallback(
    <T = Json,>(path: string, opts: { method?: string; body?: unknown } = {}) =>
      call<T>(path, { ...opts, token, onUnauthorized: () => drop("Your session ended. Please sign in again.") }),
    [token, drop],
  )

  const signOut = useCallback(() => {
    if (token) void fetch("/api/logout", { method: "POST", headers: { authorization: "Bearer " + token } }).catch(() => {})
    drop("")
  }, [token, drop])

  return {
    token,
    me,
    role: me ? roleOf(me) : "",
    msg,
    staffOnly,
    setMsg,
    setToken,
    async signIn(email, password) {
      if (!email || !password) {
        setMsg("Enter your email and password.")
        return false
      }
      try {
        const d = await call<{ access_token?: string }>("/api/login", { body: { email, password } })
        if (!d.access_token) throw new ApiError("no token", 401)
        await setToken(d.access_token)
        return true
      } catch {
        setMsg("Wrong email or password.")
        return false
      }
    },
    signOut,
    api,
  }
}

/** The sign-in card. Keeps the element ids the e2e suite fills in. */
export function StaffGate({
  staff,
  title,
  blurb,
  children,
}: {
  staff: Staff
  title: string
  blurb: string
  children?: React.ReactNode
}) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    setBusy(true)
    try {
      if (await staff.signIn(email.trim(), password)) setPassword("")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section id="gate" className="mx-auto flex min-h-screen max-w-md items-center px-4">
      <Card className="w-full elev-3">
        <CardHeader className="items-center text-center">
          <div className="mx-auto mb-1 grid size-14 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-md">
            <Coffee className="size-7" />
          </div>
          <CardTitle className="text-xl">{title}</CardTitle>
          <CardDescription>{blurb}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Input
            id="email"
            type="email"
            placeholder="Email"
            autoComplete="username"
            className="h-11 rounded-xl"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && document.getElementById("password")?.focus()}
          />
          <Input
            id="password"
            type="password"
            placeholder="Password"
            autoComplete="current-password"
            className="h-11 rounded-xl"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
          {!staff.staffOnly && (
            <Button id="loginBtn" size="lg" className="h-11 rounded-xl" disabled={busy} onClick={submit}>
              Sign in
            </Button>
          )}
          {staff.staffOnly && (
            <Button id="gateSignOut" variant="neutral" size="lg" className="h-11 rounded-xl" onClick={staff.signOut}>
              Sign out
            </Button>
          )}
          <div id="gateMsg" role="status" className="min-h-5 text-center text-sm text-destructive">
            {staff.msg}
          </div>
          {children}
        </CardContent>
      </Card>
    </section>
  )
}
