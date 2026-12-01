import type {
  ErrorCode,
  FieldName,
  FieldValue,
  Method,
  Result,
  StatusCode,
  Trailers,
} from "./gen/interfaces/wasi-http-types.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

export class Fields {
  private map = new Map<string, Uint8Array[]>();

  constructor(init?: Headers) {
    if (init) {
      init.forEach((value, key) => {
        const k = key.toLowerCase();
        const list = this.map.get(k) ?? [];
        list.push(enc.encode(value));
        this.map.set(k, list);
      });
    }
  }

  get(name: FieldName): Array<FieldValue> {
    return this.map.get(name.toLowerCase()) ?? [];
  }

  set(name: FieldName, value: Array<FieldValue>): void {
    this.map.set(name.toLowerCase(), value);
  }

  toHeaders(): Headers {
    const h = new Headers();
    for (const [k, vals] of this.map) {
      for (const v of vals) {
        h.append(k, dec.decode(v));
      }
    }
    return h;
  }
}

function toWasiMethod(m: string): Method {
  switch (m.toUpperCase()) {
    case "GET":
      return { tag: "get" };
    case "HEAD":
      return { tag: "head" };
    case "POST":
      return { tag: "post" };
    case "PUT":
      return { tag: "put" };
    case "DELETE":
      return { tag: "delete" };
    case "CONNECT":
      return { tag: "connect" };
    case "OPTIONS":
      return { tag: "options" };
    case "TRACE":
      return { tag: "trace" };
    case "PATCH":
      return { tag: "patch" };
    default:
      return { tag: "other", val: m };
  }
}

export class WasiRequest {
  private readonly req: globalThis.Request;
  private readonly url: URL;
  private readonly bodyBytes: Uint8Array;
  private readonly headers: Fields;

  constructor(req: globalThis.Request, bodyBytes: Uint8Array) {
    this.req = req;
    this.url = new URL(req.url);
    this.bodyBytes = bodyBytes;
    this.headers = new Fields(req.headers);
  }

  getMethod(): Method {
    return toWasiMethod(this.req.method);
  }

  getPathWithQuery(): string | undefined {
    return this.url.pathname + this.url.search;
  }

  getHeaders(): Fields {
    return this.headers;
  }

  static consumeBody(
    this_: WasiRequest,
    _res: PromiseLike<Result<void, ErrorCode>>,
  ): [AsyncIterable<number>, PromiseLike<Result<Trailers | undefined, ErrorCode>>] {
    const bytes = this_.bodyBytes;
    async function* streamBytes(): AsyncIterable<number> {
      for (let i = 0; i < bytes.length; i++) {
        yield bytes[i];
      }
    }
    return [streamBytes(), Promise.resolve({ tag: "ok", val: undefined })];
  }
}

export class WasiResponse {
  status: StatusCode = 200;
  readonly headers: Fields;
  readonly contents: AsyncIterable<number> | undefined;

  private constructor(headers: Fields, contents: AsyncIterable<number> | undefined) {
    this.headers = headers;
    this.contents = contents;
  }

  static new(
    headers: Fields,
    contents: AsyncIterable<number> | undefined,
    _trailers: PromiseLike<Result<Trailers | undefined, ErrorCode>>,
  ): [WasiResponse, PromiseLike<Result<void, ErrorCode>>] {
    return [new WasiResponse(headers, contents), Promise.resolve({ tag: "ok", val: undefined })];
  }

  setStatusCode(statusCode: StatusCode): void {
    this.status = statusCode;
  }

  async toFetchResponse(): Promise<globalThis.Response> {
    const chunks: number[] = [];
    if (this.contents) {
      for await (const byte of this.contents) {
        chunks.push(byte);
      }
    }
    return new Response(new Uint8Array(chunks), {
      status: this.status,
      headers: this.headers.toHeaders(),
    });
  }
}

export function createWasiImports(
  env: Record<string, unknown>,
  getDynamicConfig?: () => Record<string, string>,
) {
  const noop = () => {};
  const emptyList = () => [];
  const noopStream = {
    write: (bytes: Uint8Array) => BigInt(bytes.length),
    blockingWriteAndFlush: (bytes: Uint8Array) => {
      if (bytes.length > 0) console.log(dec.decode(bytes).trimEnd());
    },
    flush: noop,
    blockingFlush: noop,
    checkWrite: () => 65536n,
    subscribe: () => ({ ready: () => true, block: noop }),
    [Symbol.dispose]: noop,
  };
  const stdinStream = {
    read: () => new Uint8Array(0),
    blockingRead: () => new Uint8Array(0),
    skip: () => 0n,
    blockingSkip: () => 0n,
    subscribe: () => ({ ready: () => true, block: noop }),
    [Symbol.dispose]: noop,
  };

  return {
    "wasi:cli/environment@0.2.12": {
      getEnvironment: emptyList,
      getArguments: emptyList,
      initialCwd: () => undefined,
    },
    "wasi:cli/exit@0.2.12": {
      exit: (status: { tag: string }) => {
        throw new Error(`WASI exit: ${status.tag}`);
      },
    },
    "wasi:cli/stderr@0.2.12": { getStderr: () => noopStream },
    "wasi:cli/stdin@0.2.12": { getStdin: () => stdinStream },
    "wasi:cli/stdout@0.2.12": { getStdout: () => noopStream },
    "wasi:cli/terminal-input@0.2.12": { TerminalInput: class {} },
    "wasi:cli/terminal-output@0.2.12": { TerminalOutput: class {} },
    "wasi:cli/terminal-stderr@0.2.12": { getTerminalStderr: () => undefined },
    "wasi:cli/terminal-stdin@0.2.12": { getTerminalStdin: () => undefined },
    "wasi:cli/terminal-stdout@0.2.12": { getTerminalStdout: () => undefined },
    "wasi:clocks/monotonic-clock@0.2.12": {
      now: () => BigInt(Math.floor(performance.now() * 1_000_000)),
      resolution: () => 1_000_000n,
      subscribeInstant: () => ({ ready: () => true, block: noop }),
      subscribeDuration: () => ({ ready: () => true, block: noop }),
    },
    "wasi:clocks/system-clock@0.3.0": {
      now: () => {
        const ms = Date.now();
        return {
          seconds: BigInt(Math.floor(ms / 1000)),
          nanoseconds: (ms % 1000) * 1_000_000,
        };
      },
      getResolution: () => ({ seconds: 0n, nanoseconds: 1_000_000 }),
    },
    "wasi:config/store@0.2.0-rc.1": {
      get: (key: string) => {
        const dyn = getDynamicConfig?.();
        if (dyn && typeof dyn[key] === "string") return dyn[key];
        const v = env[key];
        return typeof v === "string" ? v : undefined;
      },
      getAll: () => {
        const merged: Record<string, string> = {};
        for (const [k, v] of Object.entries(env)) {
          if (typeof v === "string") merged[k] = v;
        }
        if (getDynamicConfig) {
          for (const [k, v] of Object.entries(getDynamicConfig())) merged[k] = v;
        }
        return Object.entries(merged);
      },
    },
    "wasi:http/types@0.3.0": {
      Fields,
      Request: WasiRequest,
      Response: WasiResponse,
    },
    "wasi:io/error@0.2.12": {
      Error: class WasiIoError {
        toDebugString() {
          return "io error";
        }
      },
    },
    "wasi:io/poll@0.2.12": {
      Pollable: class {},
      poll: (list: unknown[]) => list.map((_, i) => i),
    },
    "wasi:io/streams@0.2.12": {
      InputStream: class {},
      OutputStream: class {},
    },
  };
}
