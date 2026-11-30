import { useCallback, useEffect, useRef } from "react"
import { ApiError, type Json } from "@/lib/api"
import type { Staff } from "@/lib/staff"

export interface Res {
  ok: boolean
  status: number
  d: Json
}
export type Req = (path: string, opts?: { method?: string; body?: unknown }) => Promise<Res>

/**
 * A request function that is stable across renders and never throws on an HTTP error: screens read
 * `ok`/`status`/`d` and pick their own message. A 401 still sends the whole screen back to the gate.
 */
export function useReq(staff: Staff): Req {
  const ref = useRef(staff)
  useEffect(() => {
    ref.current = staff
  })
  return useCallback(async (path, opts) => {
    try {
      return { ok: true, status: 200, d: await ref.current.api(path, opts) }
    } catch (e) {
      if (e instanceof ApiError) return { ok: false, status: e.status, d: { error: e.message } }
      throw e
    }
  }, [])
}

/** Runs `fn` now and then every `ms`; always calls the latest `fn` without restarting the timer. */
export function usePoll(fn: () => Promise<void>, ms: number) {
  const ref = useRef(fn)
  useEffect(() => {
    ref.current = fn
  })
  useEffect(() => {
    void ref.current().catch(() => {})
    const t = setInterval(() => void ref.current().catch(() => {}), ms)
    return () => clearInterval(t)
  }, [ms])
}

export const num = (v: unknown) => Number(v || 0)
export const money = (c: unknown) => (num(c) / 100).toFixed(2)
export const euro = (c: unknown) => "€" + money(c)
export const pad2 = (n: number) => String(n).padStart(2, "0")
export const plural = (n: number, one: string, many?: string) => `${n} ${n === 1 ? one : many || one + "s"}`
