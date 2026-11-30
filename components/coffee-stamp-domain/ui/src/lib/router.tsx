import { useEffect, useSyncExternalStore } from "react"

const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  window.addEventListener("popstate", fn)
  return () => {
    listeners.delete(fn)
    window.removeEventListener("popstate", fn)
  }
}

export const usePath = () =>
  useSyncExternalStore(subscribe, () => location.pathname.replace(/\/+$/, "") || "/")

export function navigate(to: string) {
  if (to === location.pathname) return
  history.pushState({}, "", to)
  listeners.forEach((fn) => fn())
  window.scrollTo(0, 0)
}

/** An in-app link: a real href, so open-in-new-tab still works, but a plain click stays in the SPA. */
export function Link({ to, children, ...rest }: { to: string } & React.ComponentProps<"a">) {
  return (
    <a
      href={to}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        e.preventDefault()
        navigate(to)
      }}
      {...rest}
    >
      {children}
    </a>
  )
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title
  }, [title])
}
