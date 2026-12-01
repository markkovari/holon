import { cn } from "@/lib/utils"

export type KioskCall = <T = Record<string, any>>( // eslint-disable-line @typescript-eslint/no-explicit-any
  path: string,
  opts?: { method?: string; body?: unknown; anon?: boolean; keepalive?: boolean },
) => Promise<T>

/** Who an order is for: a member (green) or a guest (dashed). Shared by the cart and the confirmation. */
export function IdentityBanner({
  id,
  member,
  title,
  sub,
  className,
  action,
}: {
  id: string
  member: boolean
  title: string
  sub: string
  className?: string
  action?: React.ReactNode
}) {
  return (
    <div
      id={id}
      role="status"
      aria-live="polite"
      className={cn(
        "banner flex items-center justify-between gap-4 rounded-2xl border-2 px-5 py-3 text-2xl leading-tight font-extrabold shadow-sm",
        member
          ? "member border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200"
          : "guest border-dashed border-amber-700/40 bg-amber-50 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200",
        className,
      )}
    >
      <div>
        {title}
        <small className="mt-0.5 block text-base font-semibold opacity-90">{sub}</small>
      </div>
      {action}
    </div>
  )
}

