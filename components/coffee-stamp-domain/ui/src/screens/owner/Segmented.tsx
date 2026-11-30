import { cn } from "@/lib/utils"

export interface SegItem {
  v: string | number
  label: string
  id?: string
}

/** A pill group of mutually exclusive chips. Keeps `.chip`, `aria-pressed` and a `data-*` value for the e2e suite. */
export function Segmented({
  id,
  label,
  items,
  value,
  onChange,
  dataAttr,
  className,
  size = "md",
}: {
  id?: string
  label: string
  items: SegItem[]
  value: string | number
  onChange: (v: string | number) => void
  dataAttr: "data-v" | "data-days" | "data-m" | "data-fill"
  className?: string
  size?: "sm" | "md"
}) {
  return (
    <div
      id={id}
      role="group"
      aria-label={label}
      className={cn("chips inline-flex flex-wrap gap-1 rounded-xl bg-muted p-1 shadow-inner", className)}
    >
      {items.map((it) => {
        const on = String(it.v) === String(value)
        const attr = { [dataAttr]: String(it.v) } as Record<string, string>
        return (
          <button
            key={String(it.v)}
            id={it.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(it.v)}
            className={cn(
              "chip rounded-lg font-semibold whitespace-nowrap transition-all outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              size === "sm" ? "px-3 py-1 text-xs" : "px-3.5 py-1.5 text-sm",
              on
                ? "on bg-primary text-primary-foreground shadow-md"
                : "text-muted-foreground hover:bg-card hover:text-foreground",
            )}
            {...attr}
          >
            {it.label}
          </button>
        )
      })}
    </div>
  )
}
