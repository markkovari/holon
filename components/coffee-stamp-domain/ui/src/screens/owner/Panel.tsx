import { Card, CardContent, CardTitle } from "@/components/ui/card"
import { cn } from "@/lib/utils"

/** A floating section card with a heading and an optional right-hand control. */
export function Panel({
  id,
  title,
  titleId,
  action,
  className,
  children,
}: {
  id?: string
  title?: React.ReactNode
  titleId?: string
  action?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <Card id={id} className={cn("gap-4 rounded-2xl shadow-md", className)}>
      {(title || action) && (
        <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 px-(--card-spacing)">
          {title && (
            <CardTitle id={titleId} className="text-base font-semibold text-primary">
              {title}
            </CardTitle>
          )}
          {action}
        </div>
      )}
      <CardContent>{children}</CardContent>
    </Card>
  )
}

export function Muted({ className, ...props }: React.ComponentProps<"span">) {
  return <span className={cn("text-sm text-muted-foreground", className)} {...props} />
}

export function Field({ label, htmlFor, className, children }: { label: React.ReactNode; htmlFor?: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("flex min-w-40 flex-1 flex-col gap-1.5", className)}>
      <label htmlFor={htmlFor} className="text-xs font-bold tracking-wide text-muted-foreground uppercase">
        {label}
      </label>
      {children}
    </div>
  )
}

export function StatTile({ value, label }: { value: React.ReactNode; label: string }) {
  return (
    <div className="stat rounded-2xl border bg-secondary/60 px-3 py-4 text-center shadow-sm">
      <b className="block text-3xl leading-tight font-extrabold text-primary">{value}</b>
      <span className="text-xs text-muted-foreground">{label}</span>
    </div>
  )
}

export function Bar({ pct, green }: { pct: number; green?: boolean }) {
  return (
    <div className="h-3 overflow-hidden rounded-full bg-muted">
      <div
        className={cn("bar-fill h-full rounded-full transition-[width] duration-500", green ? "green bg-gradient-to-r from-emerald-500 to-emerald-300" : "bg-gradient-to-r from-chart-2 to-chart-3")}
        style={{ width: `${pct}%` }}
      />
    </div>
  )
}
