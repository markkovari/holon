import { useEffect, useState } from "react"
import { toast } from "sonner"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import type { KioskCall } from "./shared"

interface Msg {
  title?: string
  body?: string
  text?: string
  message?: string
  at?: number
  read?: boolean
}

export default function InboxSheet({
  api,
  onClose,
  onRead,
}: {
  api: KioskCall
  onClose: () => void
  onRead: () => void
}) {
  const [msgs, setMsgs] = useState<Msg[] | null>(null)

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const d = await api<{ messages?: Msg[]; unread?: number }>("/api/me/inbox")
        if (!live) return
        setMsgs(d.messages || [])
        if (d.unread) {
          await api("/api/me/inbox/read", { method: "POST" })
          onRead()
        }
      } catch (e) {
        if (live) setMsgs([])
        toast.error((e as Error).message)
      }
    })()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        id="inboxSheet"
        showCloseButton={false}
        className="max-h-[94vh] w-[min(1100px,calc(100%-2rem))] max-w-none overflow-auto rounded-3xl p-8 shadow-xl sm:max-w-none"
      >
        <Button
          id="inboxClose"
          variant="secondary"
          aria-label="Close"
          onClick={onClose}
          className="absolute top-5 right-5 size-14 rounded-full shadow-sm"
        >
          <X className="size-6" />
        </Button>
        <DialogTitle id="inboxTitle" className="text-4xl font-extrabold tracking-tight">
          Messages
        </DialogTitle>
        <DialogDescription className="text-xl text-muted-foreground">Offers and news from the shop.</DialogDescription>
        <div id="inboxList" className="mt-2 flex flex-col gap-3">
          {msgs === null && <p className="sub text-xl text-muted-foreground">Loading…</p>}
          {msgs?.length === 0 && <p className="sub text-xl text-muted-foreground">Nothing yet. Offers will show up here.</p>}
          {msgs?.map((m, i) => {
            const when = m.at ? new Date(m.at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : ""
            return (
              <div
                key={i}
                className={cn("msg rounded-2xl border bg-card px-6 py-5 shadow-sm", !m.read && "unread border-primary/50 shadow-md")}
              >
                <b className="mb-1 block text-2xl">{m.title || "From the shop"}</b>
                <span className="text-xl text-muted-foreground">{m.body || m.text || m.message || ""}</span>
                {when && <time className="mt-1.5 block text-base text-muted-foreground/80">{when}</time>}
              </div>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
