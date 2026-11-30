import { useEffect, useState } from "react"
import { toast } from "sonner"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { QrImage } from "./QrImage"
import type { KioskCall } from "./shared"

const fieldCls = "h-16 rounded-2xl bg-background px-5 text-xl shadow-xs md:text-xl"

export default function SignInSheet({
  api,
  onSignedIn,
  onClose,
}: {
  api: KioskCall
  onSignedIn: (token: string, name?: string) => Promise<void>
  onClose: () => void
}) {
  const [create, setCreate] = useState(false)
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [pass, setPass] = useState("")
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [qr, setQr] = useState("")
  const [timer, setTimer] = useState("Getting a code…")
  const [retry, setRetry] = useState(false)

  // The QR: a pairing the phone approves. The shop screen then receives that customer's session.
  useEffect(() => {
    let over = false
    let tick = 0
    let poll = 0
    const end = (text: string) => {
      if (over) return
      over = true
      clearInterval(tick)
      clearInterval(poll)
      setQr("")
      setTimer(text)
      setRetry(true)
    }
    setRetry(false)
    setQr("")
    setTimer("Getting a code…")
    ;(async () => {
      let p: Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
      try {
        p = await api("/api/kiosk/pair", { method: "POST", anon: true, body: { origin: location.origin } })
      } catch (e) {
        if (over) return
        setTimer("Couldn't get a code.")
        setRetry(true)
        toast.error((e as Error).message)
        return
      }
      if (over) return
      let left = p.ttlSecs || 60
      setQr(p.qrSvg)
      setTimer(`Code valid for ${left}s`)
      tick = window.setInterval(() => {
        left -= 1
        if (left <= 0) end("Code expired.")
        else setTimer(`Code valid for ${left}s`)
      }, 1000)
      poll = window.setInterval(async () => {
        try {
          const s = await api<Record<string, any>>(`/api/kiosk/pair/${encodeURIComponent(p.id)}`, { anon: true }) // eslint-disable-line @typescript-eslint/no-explicit-any
          if (over) return
          if (s.status === "approved" && s.access_token) {
            over = true
            clearInterval(tick)
            clearInterval(poll)
            await onSignedIn(s.access_token, s.name)
            onClose()
          } else if (s.status === "denied") end("That wasn't you — no problem.")
          else if (s.status === "expired" || s.status === "consumed") end("Code expired.")
        } catch {
          /* transient; the countdown still ends the attempt */
        }
      }, 1000)
    })()
    return () => {
      over = true
      clearInterval(tick)
      clearInterval(poll)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt])

  const submit = async () => {
    const mail = email.trim()
    if (!mail || !pass) return void toast.error("Enter your email and password.")
    if (create && !name.trim()) return void toast.error("Tell us your name.")
    setBusy(true)
    try {
      if (create) await api("/api/register", { method: "POST", anon: true, body: { name: name.trim(), email: mail, password: pass } })
      const t = await api<{ access_token: string }>("/api/login", { method: "POST", anon: true, body: { email: mail, password: pass } })
      await onSignedIn(t.access_token)
      onClose()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const enter = (e: React.KeyboardEvent) => e.key === "Enter" && submit()

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        id="sheet"
        showCloseButton={false}
        className="max-h-[94vh] w-[min(1100px,calc(100%-2rem))] max-w-none overflow-auto rounded-3xl p-8 shadow-xl sm:max-w-none"
      >
        <Button
          id="sheetClose"
          variant="secondary"
          size="icon-lg"
          aria-label="Close"
          onClick={onClose}
          className="absolute top-5 right-5 size-14 rounded-full shadow-sm"
        >
          <X className="size-6" />
        </Button>
        <DialogTitle id="sheetTitle" className="text-4xl font-extrabold tracking-tight">
          Sign in
        </DialogTitle>
        <DialogDescription className="text-xl text-muted-foreground">
          Collect stamps, get offers, re-order in one tap.
        </DialogDescription>
        <div className="paths mt-2 grid items-start gap-8 md:grid-cols-[1.1fr_1fr]">
          <div>
            <div id="pairBox" className="rounded-3xl bg-white p-5 text-center text-neutral-900 shadow-lg ring-1 ring-black/5">
              <div
                id="pairQr"
                aria-label="Shop sign-in QR code"
                className="mx-auto min-h-8 max-w-[420px]"
              >
                <QrImage svg={qr} alt="" className="mx-auto block h-auto w-full" />
              </div>
              <div id="pairTimer" className="mt-3 text-xl font-bold text-neutral-600">
                {timer}
              </div>
            </div>
            <p id="pairHelp" className="mt-4 mb-0 text-center text-2xl font-extrabold">
              Scan with your phone, tap “It was me”
            </p>
            <div className="text-center">
              {retry && (
                <Button id="pairRetry" onClick={() => setAttempt((a) => a + 1)} className="mt-3 h-16 rounded-2xl px-8 text-xl font-extrabold shadow-md">
                  Show a new code
                </Button>
              )}
            </div>
          </div>
          <div className="flex flex-col gap-4">
            <p className="or m-0 text-base tracking-widest text-muted-foreground uppercase">or with email</p>
            {create && (
              <div id="nameField">
                <Input
                  id="nameFieldInput"
                  placeholder="Your name"
                  aria-label="Your name"
                  autoComplete="name"
                  className={fieldCls}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={enter}
                />
              </div>
            )}
            <Input
              id="emailInput"
              type="email"
              placeholder="Email"
              aria-label="Email"
              autoComplete="email"
              className={fieldCls}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={enter}
            />
            <Input
              id="passInput"
              type="password"
              placeholder="Password"
              aria-label="Password"
              autoComplete={create ? "new-password" : "current-password"}
              className={fieldCls}
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              onKeyDown={enter}
            />
            <Button id="loginBtn" disabled={busy} onClick={submit} className="h-16 w-full rounded-2xl text-xl font-extrabold shadow-md">
              {create ? "Create my account" : "Sign in"}
            </Button>
            <Button
              id="modeToggle"
              variant="outline"
              onClick={() => setCreate((c) => !c)}
              className="h-16 w-full rounded-2xl text-xl font-bold shadow-xs"
            >
              {create ? "I already have an account" : "Create an account"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
