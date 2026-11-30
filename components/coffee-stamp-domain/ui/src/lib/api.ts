export class ApiError extends Error {
  status: number
  net: boolean
  constructor(message: string, status = 0, net = false) {
    super(message)
    this.status = status
    this.net = net
  }
}

export type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export interface CallOptions {
  method?: string
  body?: unknown
  token?: string | null
  /** Called on a 401 so the screen can send the user back to its sign-in. */
  onUnauthorized?: () => void
}

/** JSON in, JSON out. Throws ApiError carrying the server's `error`/`message` and HTTP status. */
export async function call<T = Json>(path: string, opts: CallOptions = {}): Promise<T> {
  const headers: Record<string, string> = {}
  if (opts.body !== undefined) headers["content-type"] = "application/json"
  if (opts.token) headers.authorization = "Bearer " + opts.token
  let res: Response
  try {
    res = await fetch(path, {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    })
  } catch {
    throw new ApiError("No connection. Check your signal and try again.", 0, true)
  }
  const data = await res.json().catch(() => ({}))
  if (res.status === 401) opts.onUnauthorized?.()
  if (!res.ok) throw new ApiError(data.error || data.message || "Something went wrong.", res.status)
  return data as T
}

/** A token kept in localStorage; every screen owns its own key, as before. */
export const storedToken = {
  get(key: string): string {
    try {
      return localStorage.getItem(key) ?? ""
    } catch {
      return ""
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value)
    } catch {
      /* private mode: sign in each time */
    }
  },
  clear(key: string) {
    try {
      localStorage.removeItem(key)
    } catch {
      /* nothing stored */
    }
  },
}

export const STAFF_TOKEN_KEY = "coffee_staff_token"
export const CUSTOMER_TOKEN_KEY = "coffee_customer_token"
