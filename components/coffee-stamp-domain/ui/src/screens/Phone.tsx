import { useEffect, useState } from "react"
import { Check, Coffee } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { ApiError, call, CUSTOMER_TOKEN_KEY, storedToken, type Json } from "@/lib/api"
import { eur } from "@/lib/format"
import { useTitle } from "@/lib/router"

type Step = "boot" | "login" | "confirm" | "done" | "error"
type Kind = "signin" | "order"

// Opened on the customer's own phone after scanning a QR on the shop screen. The phone keeps its
// own token; the kiosk never sees it.
export default function Phone({ pairId }: { pairId: string }) {
  useTitle("At the shop")
  const [token, setToken] = useState(() => storedToken.get(CUSTOMER_TOKEN_KEY))
  const [step, setStep] = useState<Step>("boot")
  const [kind, setKind] = useState<Kind>("signin")
  const [order, setOrder] = useState<Json | null>(null)
  const [who, setWho] = useState("")
  const [msg, setMsg] = useState("")
  const [busy, setBusy] = useState(false)
  const [createMode, setCreateMode] = useState(false)
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [errTitle, setErrTitle] = useState("")
  const [errSub, setErrSub] = useState("")
  const [doneTitle, setDoneTitle] = useState("")
  const [doneSub, setDoneSub] = useState("")

  const fail = (status?: number, k: Kind = kind) => {
    if (k === "order") {
      setErrTitle("This code expired or the order is already paid")
      setErrSub("Orders can only be linked while the shop screen is still showing the code, before you pay.")
    } else {
      setErrTitle("This code expired")
      setErrSub(status === 409 ? "It was already used. Scan the code on the shop screen again." : "Scan the code on the shop screen again.")
    }
    setStep("error")
    setMsg("")
  }

  const toLogin = (message = "") => {
    setToken("")
    storedToken.clear(CUSTOMER_TOKEN_KEY)
    setStep("login")
    setMsg(message)
  }

  const confirmStep = async (t: string) => {
    try {
      const me = await call("/api/me", { token: t })
      setWho(me.name || me.email || "your account")
      setStep("confirm")
      setMsg("")
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) toLogin()
      else setMsg((e as Error).message)
    }
  }

  useEffect(() => {
    let live = true
    void (async () => {
      if (!pairId || pairId === "m") return fail()
      try {
        const p = await call("/api/kiosk/pair/" + encodeURIComponent(pairId))
        if (!live) return
        const k: Kind = p.kind === "order" ? "order" : "signin"
        setKind(k)
        setOrder(p.order || null)
        if (p.status && p.status !== "pending") return fail(undefined, k)
      } catch (e) {
        if (!(e instanceof ApiError) || !e.net) return fail((e as ApiError).status)
        setMsg((e as Error).message) // no signal: show the page anyway, the tap will say what happened
      }
      if (token) void confirmStep(token)
      else setStep("login")
    })()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairId])

  const answer = async (approve: boolean) => {
    setBusy(true)
    try {
      await call(`/api/kiosk/pair/${encodeURIComponent(pairId)}/approve`, { body: { approve }, token })
      if (approve && kind === "order") {
        setDoneTitle("✓ Stamp will count when you pay")
        setDoneSub("Offers and free coffee need signing in before you order. You can close this page.")
      } else if (approve) {
        setDoneTitle("You're signed in on the shop screen")
        setDoneSub("Look up — your stamps and offers are there. You can close this page.")
      } else {
        setDoneTitle(kind === "order" ? "Okay, this order stays a guest order" : "Okay, we didn't sign you in")
        setDoneSub("The shop screen stays as it was.")
      }
      setStep("done")
      setMsg("")
    } catch (e) {
      const err = e as ApiError
      if (err.status === 401) toLogin("Please sign in again.")
      else if (err.net) setMsg(err.message)
      else fail(err.status)
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    const em = email.trim()
    const nm = name.trim()
    if (!em || !password) return setMsg("Enter your email and password.")
    if (createMode && !nm) return setMsg("Tell us your name.")
    setBusy(true)
    setMsg("")
    try {
      if (createMode) await call("/api/register", { body: { name: nm, email: em, password } })
      const t = await call("/api/login", { body: { email: em, password } })
      setToken(t.access_token)
      storedToken.set(CUSTOMER_TOKEN_KEY, t.access_token)
      await confirmStep(t.access_token)
    } catch (e) {
      setMsg((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const order_ = kind === "order"
  const field = "h-14 rounded-2xl bg-background text-base shadow-xs"
  const onEnter = (e: React.KeyboardEvent) => e.key === "Enter" && submit()

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-5 py-8 text-center">
      <div className="mx-auto mb-4 grid size-16 place-items-center rounded-3xl bg-primary text-primary-foreground shadow-lg" aria-hidden="true">
        <Coffee className="size-8" />
      </div>

      {step === "login" && (
        <section id="stepLogin" className="space-y-3">
          <h1 id="loginTitle" className="text-3xl font-bold tracking-tight">
            {order_ ? "Sign in to collect your stamp" : "Sign in to the shop screen"}
          </h1>
          <p id="loginSub" className="pb-2 text-muted-foreground">
            {order_ ? "One quick sign-in, then tap “It was me”." : "One quick sign-in, then just tap."}
          </p>
          {createMode && (
            <Input id="phoneNameInput" className={field} placeholder="Your name" aria-label="Your name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={onEnter} />
          )}
          <Input id="phoneEmail" className={field} type="email" placeholder="Email" aria-label="Email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={onEnter} />
          <Input id="phonePass" className={field} type="password" placeholder="Password" aria-label="Password" autoComplete={createMode ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={onEnter} />
          <Button id="phoneLogin" size="lg" className="h-16 w-full rounded-2xl text-lg font-bold shadow-md" disabled={busy} onClick={submit}>
            {createMode ? "Create my account" : "Sign in"}
          </Button>
          <Button id="phoneMode" variant="neutral" size="lg" className="h-14 w-full rounded-2xl text-base" onClick={() => setCreateMode((m) => !m)}>
            {createMode ? "I already have an account" : "Create an account"}
          </Button>
        </section>
      )}

      {step === "confirm" && (
        <section id="stepConfirm" className="space-y-4">
          {!order_ ? (
            <div id="confirmSignin" className="space-y-2">
              <h1 className="text-3xl font-bold tracking-tight">
                Sign in the shop screen as <span id="phoneName" className="text-primary">{who}</span>?
              </h1>
              <p className="text-muted-foreground">Only tap if you're standing at the shop screen right now.</p>
            </div>
          ) : (
            <div id="confirmOrder" className="space-y-3">
              <h1 className="text-3xl font-bold tracking-tight">Is this your order?</h1>
              <Card className="elev-3">
                <CardContent id="phoneOrder" className="text-xl font-bold leading-snug">
                  Order #{order?.orderNumber}
                  <small className="block text-2xl text-primary">
                    {order?.summary || ""}
                    {order?.chargeCents != null ? " · " + eur(order.chargeCents) : ""}
                  </small>
                </CardContent>
              </Card>
              <p className="text-muted-foreground">
                The stamp goes to <span id="phoneOrderName" className="font-bold text-primary">{who}</span>. Only tap if this is the order you just placed.
              </p>
            </div>
          )}
          <Button
            id="itWasMe"
            className="h-32 w-full rounded-3xl bg-ok text-4xl font-extrabold text-white shadow-xl transition-transform hover:bg-ok/90 active:translate-y-1 active:shadow-md"
            disabled={busy}
            onClick={() => answer(true)}
          >
            It was me
          </Button>
          <Button id="notMe" variant="neutral" size="lg" className="h-14 rounded-full px-8 text-base" disabled={busy} onClick={() => answer(false)}>
            Not me
          </Button>
        </section>
      )}

      {step === "done" && (
        <section id="stepDone" role="status" className="space-y-3">
          <div className="mx-auto grid size-28 place-items-center rounded-full bg-ok text-white shadow-xl" aria-hidden="true">
            <Check className="size-16" strokeWidth={3} />
          </div>
          <h1 id="doneTitle" className="text-3xl font-bold tracking-tight">{doneTitle}</h1>
          <p id="doneSub" className="text-muted-foreground">{doneSub}</p>
        </section>
      )}

      {step === "error" && (
        <section id="stepError" role="alert" className="space-y-3">
          <h1 id="errTitle" className="text-3xl font-bold tracking-tight">{errTitle}</h1>
          <p id="errSub" className="text-muted-foreground">{errSub}</p>
        </section>
      )}

      <div id="phoneMsg" role="status" aria-live="polite" className="mt-4 min-h-7 font-semibold text-destructive">
        {msg}
      </div>
    </main>
  )
}
