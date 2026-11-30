import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { eur } from "@/lib/format"
import { cn } from "@/lib/utils"
import { first } from "./cart"
import { QrImage } from "./QrImage"
import { IdentityBanner, type KioskCall } from "./shared"
import type { Bind, Order } from "./types"

const CONFIRM_IDLE_MS = 120000
const STATUS: Record<string, [string, string]> = {
  queued: ["In the queue", "We have your order."],
  brewing: ["Brewing ☕", "Your drink is being made."],
  ready: ["Ready! ✅", "Pick it up at the counter."],
  picked_up: ["Enjoy! ✅", "Thanks for stopping by."],
}
const STATUS_STYLE: Record<string, string> = {
  queued: "border-border bg-secondary text-secondary-foreground",
  brewing: "border-sky-500 bg-sky-50 text-sky-800",
  ready: "border-emerald-500 bg-emerald-50 text-emerald-800",
  picked_up: "border-emerald-500 bg-emerald-50 text-emerald-800",
}

type BindState = "none" | "qr" | "expired" | "bound"

export default function ConfirmScreen({
  order,
  bind: firstBind,
  api,
  onClose,
  onApproved,
  onBindId,
}: {
  order: Order
  bind: Bind | null
  api: KioskCall
  onClose: () => void
  onApproved: () => void
  onBindId: (id: string | null) => void
}) {
  const [status, setStatus] = useState(order.status || "queued")
  const [approved, setApproved] = useState(!!order.purchaseApprovedAt)
  const [boundTo, setBoundTo] = useState<string | null>(order.boundTo || null)
  const [charge, setCharge] = useState(order.chargeCents ?? 0)
  const [bind, setBind] = useState<Bind | null>(firstBind)
  const [bindState, setBindState] = useState<BindState>("none")
  const [left, setLeft] = useState(0)
  const [hintOverride, setHintOverride] = useState<string | null>(null)
  const [resetting, setResetting] = useState(false)
  const doneRef = useRef<HTMLButtonElement>(null)
  const boundRef = useRef(boundTo)
  const approvedRef = useRef(approved)
  useEffect(() => {
    boundRef.current = boundTo
    approvedRef.current = approved
  }, [boundTo, approved])
  const guestLine =
    order.customerName && order.customerName !== "Guest" ? `We'll call ${order.customerName}` : "We'll call your name"

  const refreshStatus = useCallback(async () => {
    const s = await api<Record<string, any>>(`/api/orders/${encodeURIComponent(order.id)}/status`, { anon: true }) // eslint-disable-line @typescript-eslint/no-explicit-any
    const was = approvedRef.current
    setStatus(s.status)
    setApproved(!!s.approved)
    setBoundTo(s.boundTo || null)
    if (s.chargeCents != null) setCharge(s.chargeCents)
    setHintOverride(null)
    if (s.approved && !was) onApproved()
  }, [api, order.id, onApproved])

  useEffect(() => {
    const t = setInterval(() => refreshStatus().catch(() => { /* keep trying; the counter still has the order */ }), 2000)
    return () => clearInterval(t)
  }, [refreshStatus])

  useEffect(() => {
    if (status !== "picked_up") return
    const t = setTimeout(onClose, 12000)
    return () => clearTimeout(t)
  }, [status, onClose])

  // Nobody touching the screen: it goes back to the menu.
  const idleRef = useRef(0)
  const armIdle = useCallback(() => {
    clearTimeout(idleRef.current)
    idleRef.current = window.setTimeout(onClose, CONFIRM_IDLE_MS)
  }, [onClose])
  useEffect(() => {
    armIdle()
    return () => clearTimeout(idleRef.current)
  }, [armIdle])

  // The scan code for guests: a countdown, and a poll for the phone's answer.
  useEffect(() => {
    onBindId(bind?.id ?? null)
    if (!bind?.id) {
      setBindState("none")
      return
    }
    if (boundRef.current) {
      setBindState("bound")
      return
    }
    setBindState(bind.qrSvg ? "qr" : "none")
    let remaining = bind.ttlSecs || 120
    setLeft(remaining)
    const mine = bind.id
    let dead = false
    const stop = () => {
      dead = true
      clearInterval(tick)
      clearInterval(poll)
    }
    const tick = setInterval(() => {
      remaining -= 1
      if (remaining <= 0) {
        stop()
        setBindState("expired")
      } else setLeft(remaining)
    }, 1000)
    const poll = setInterval(async () => {
      try {
        const p = await api<Record<string, any>>(`/api/kiosk/pair/${encodeURIComponent(mine)}`, { anon: true }) // eslint-disable-line @typescript-eslint/no-explicit-any
        if (dead) return
        if (p.status === "approved" || p.status === "consumed") {
          stop()
          await refreshStatus()
          setBindState("bound")
        } else if (p.status === "expired" || p.status === "closed" || p.status === "denied") {
          stop()
          setBindState("expired")
        }
      } catch {
        /* transient */
      }
    }, 1000)
    return stop
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bind?.id])

  const notYou = async () => {
    if (!bind?.id) return
    setResetting(true)
    try {
      const r = await api<{ bind: Bind }>(`/api/kiosk/pair/${encodeURIComponent(bind.id)}/reset`, { method: "POST", anon: true })
      boundRef.current = null
      setBoundTo(null)
      await refreshStatus()
      setBind(r.bind)
      setHintOverride("No problem — scan the new code to collect your stamp.")
      armIdle()
    } catch (e) {
      const err = e as Error & { status?: number }
      toast.error(err.status === 409 ? "This order is already paid, so it can't change." : err.message)
    } finally {
      setResetting(false)
    }
  }

  const showQr = bindState === "qr"
  const showBox = showQr || !!boundTo
  const [statusLabel, statusHint] = STATUS[status] || STATUS.queued
  const hint =
    bindState === "expired" && !boundTo
      ? "The scan window has closed. Tap “Not you?” for a new code."
      : (hintOverride ?? statusHint)

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        id="confirm"
        showCloseButton={false}
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          doneRef.current?.focus()
        }}
        onPointerDown={armIdle}
        onKeyDown={armIdle}
        onTouchStart={armIdle}
        className="top-0 left-0 grid h-full max-h-none w-full max-w-none translate-x-0 translate-y-0 place-items-center overflow-auto rounded-none bg-[radial-gradient(circle_at_50%_30%,oklch(0.93_0.06_70),oklch(0.97_0.012_80)_70%)] p-6 text-center ring-0 sm:max-w-none"
      >
        <div
          id="confirmInner"
          className={cn(
            "grid w-full items-center gap-10 lg:gap-14",
            showBox ? "max-w-[1500px] lg:grid-cols-[minmax(0,1fr)_auto]" : "max-w-[900px]",
            !showBox && "solo",
          )}
        >
          <div>
            <DialogTitle asChild>
              <p id="confirmNumber" className="m-0 text-6xl leading-none font-black tracking-tight text-primary lg:text-8xl">
                Order #{order.orderNumber}
              </p>
            </DialogTitle>
            <DialogDescription asChild>
              <p id="confirmLine" className="mt-3 mb-7 text-3xl font-bold text-foreground lg:text-4xl">
                {boundTo ? `We'll call ${first(boundTo)}` : guestLine}
              </p>
            </DialogDescription>
            <div className="chips flex flex-wrap items-center justify-center gap-3">
              <span
                id="confirmStatus"
                data-s={status}
                className={cn(
                  "inline-block rounded-full border-2 px-10 py-4 text-3xl font-extrabold shadow-md lg:text-4xl",
                  STATUS_STYLE[status] || STATUS_STYLE.queued,
                )}
              >
                {statusLabel}
              </span>
              {approved && (
                <span
                  id="confirmApproved"
                  className="inline-block rounded-full border-2 border-emerald-500 bg-emerald-50 px-8 py-4 text-3xl font-extrabold text-emerald-800 shadow-md"
                >
                  Paid ✓
                </span>
              )}
            </div>
            {!approved && (
              <p id="confirmPay" className="mt-6 mb-0 text-3xl font-extrabold text-primary lg:text-4xl">
                {charge <= 0 ? "Nothing to pay — it's on us 🎁" : `Pay ${eur(charge)} at the counter`}
              </p>
            )}
            <IdentityBanner
              id="confirmIdentity"
              member={!!boundTo}
              title={boundTo ? `${first(boundTo)} ★` : "Guest"}
              sub={boundTo ? (approved ? "Stamp collected ✓" : "your stamp counts when you pay") : "no stamp for this order"}
              className="mx-auto mt-6 max-w-[900px] justify-center text-center text-3xl"
            />
            <div id="confirmHint" className="mt-5 min-h-9 text-xl text-muted-foreground">
              {hint}
            </div>
            <div className="btnrow mt-6 flex flex-wrap justify-center gap-4">
              {!approved && (
                <Button
                  id="notYou"
                  variant="outline"
                  disabled={resetting}
                  onClick={notYou}
                  className="h-16 rounded-full px-9 text-xl font-bold shadow-sm"
                >
                  Not you?
                </Button>
              )}
              <Button
                id="confirmDone"
                ref={doneRef}
                variant="secondary"
                onClick={onClose}
                className="h-16 rounded-full px-12 text-xl font-bold shadow-md"
              >
                Done
              </Button>
            </div>
          </div>

          {showBox && (
            <div id="bindBox" className="mx-auto w-full max-w-[520px] text-center">
              {showQr && (
                <div id="bindQrWrap" className="rounded-3xl bg-white p-5 text-neutral-900 shadow-xl">
                  <div
                    id="bindQr"
                    aria-label="Scan to collect a stamp for this order"
                  >
                    <QrImage svg={bind?.qrSvg || ""} alt="" className="block h-auto w-full" />
                  </div>
                  <div id="bindTimer" className="mt-2 text-xl font-bold text-neutral-600">
                    Code valid for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
                  </div>
                </div>
              )}
              {showQr && (
                <p id="bindHelp" className="mt-4 mb-0 text-2xl font-extrabold lg:text-3xl">
                  Scan with your phone to collect a stamp
                </p>
              )}
              {boundTo && (
                <div
                  id="bindDone"
                  className="rounded-3xl border-2 border-emerald-500 bg-emerald-50 px-7 py-6 text-3xl font-extrabold text-emerald-800 shadow-md"
                >
                  Stamp will count when you pay ✓
                </div>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
