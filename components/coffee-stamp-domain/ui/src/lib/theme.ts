import { useCallback, useEffect, useState } from "react"

export const THEME_KEY = "coffee_theme"
export type ThemeMode = "system" | "light" | "dark"
export type ResolvedTheme = "light" | "dark"

const listeners = new Set<() => void>()

export function getStoredTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === "light" || v === "dark" || v === "system") return v
  } catch {
    // ignore storage errors
  }
  return "system"
}

export function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || !window.matchMedia) return "light"
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  return mode === "system" ? getSystemTheme() : mode
}

export function applyTheme(mode: ThemeMode): ResolvedTheme {
  const resolved = resolveTheme(mode)
  if (typeof document !== "undefined") {
    const root = document.documentElement
    root.classList.toggle("dark", resolved === "dark")
    root.style.colorScheme = resolved
  }
  return resolved
}

export function setThemeMode(mode: ThemeMode): void {
  try {
    if (mode === "system") localStorage.removeItem(THEME_KEY)
    else localStorage.setItem(THEME_KEY, mode)
  } catch {
    // ignore storage errors
  }
  applyTheme(mode)
  listeners.forEach((fn) => fn())
}

export function useTheme() {
  const [mode, setModeState] = useState<ThemeMode>(() => getStoredTheme())
  const [resolved, setResolved] = useState<ResolvedTheme>(() => applyTheme(getStoredTheme()))

  useEffect(() => {
    const sync = () => {
      const m = getStoredTheme()
      setModeState(m)
      setResolved(applyTheme(m))
    }
    sync()
    listeners.add(sync)

    const mq = window.matchMedia?.("(prefers-color-scheme: dark)")
    const onMq = () => {
      if (getStoredTheme() === "system") {
        setResolved(applyTheme("system"))
      }
    }
    mq?.addEventListener?.("change", onMq)

    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY || e.key === null) sync()
    }
    window.addEventListener("storage", onStorage)

    return () => {
      listeners.delete(sync)
      mq?.removeEventListener?.("change", onMq)
      window.removeEventListener("storage", onStorage)
    }
  }, [])

  const setMode = useCallback((next: ThemeMode) => {
    setThemeMode(next)
  }, [])

  return { mode, resolved, setMode }
}
