import { Monitor, Moon, Sun } from "lucide-react"
import { useTheme, type ThemeMode } from "@/lib/theme"
import { cn } from "@/lib/utils"

const OPTIONS: Array<{ mode: ThemeMode; label: string; Icon: typeof Sun }> = [
  { mode: "light", label: "Light mode", Icon: Sun },
  { mode: "system", label: "System theme", Icon: Monitor },
  { mode: "dark", label: "Dark mode", Icon: Moon },
]

export function ThemeToggle({
  variant = "default",
  className,
}: {
  variant?: "default" | "hero"
  className?: string
}) {
  const { mode, setMode } = useTheme()
  const isHero = variant === "hero"

  return (
    <div
      role="group"
      aria-label="Color theme"
      className={cn(
        "inline-flex items-center rounded-full border p-0.5",
        isHero
          ? "border-white/20 bg-white/10 backdrop-blur"
          : "border-border bg-muted/70",
        className,
      )}
    >
      {OPTIONS.map(({ mode: m, label, Icon }) => {
        const active = mode === m
        return (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            title={label}
            aria-label={label}
            aria-pressed={active}
            className={cn(
              "inline-flex size-7 items-center justify-center rounded-full transition",
              active
                ? isHero
                  ? "bg-white text-stone-950 shadow-xs"
                  : "bg-background text-foreground shadow-xs"
                : isHero
                  ? "text-amber-100/75 hover:text-white"
                  : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" />
          </button>
        )
      })}
    </div>
  )
}
