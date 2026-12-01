import { DurableObject } from "cloudflare:workers";
// @ts-expect-error generated JS module
import { instantiate } from "./gen/coffee_stamp_domain.js";
// @ts-expect-error compiled Wasm module
import coreWasm from "./gen/coffee_stamp_domain.core.wasm";
// @ts-expect-error compiled Wasm module
import coreWasm2 from "./gen/coffee_stamp_domain.core2.wasm";
// @ts-expect-error compiled Wasm module
import coreWasm3 from "./gen/coffee_stamp_domain.core3.wasm";
import { ADMIN_HTML } from "./admin-ui.js";
// @ts-expect-error text HTML bundle
import APP_HTML from "../../../components/coffee-stamp-domain/ui/dist/index.html";
import {
  computeLoyaltyRoi,
  createHostImports,
  enrichTrendsWithSegments,
  getPublicShopInfo,
  getShopConfig,
  getStaticFile,
  hydrateUserSession,
  initSchema,
  mintSuperadminToken,
  putStaticFile,
  seedLocalPromoIfEmpty,
  setShopConfig,
  type LoyaltyRoi,
  type PublicShopInfo,
  type ShopDiscount,
} from "./host-shim.js";
import { MENU_TEMPLATE_VERSION, renderStaticMenuHtml, type MenuPayload } from "./menu-render.js";
import {
  shardNameForId,
  shardNameForKey,
  UserShardDO,
  type GlobalOrderEvent,
} from "./user-shard.js";
import { createWasiImports, WasiRequest, type WasiResponse } from "./wasi-shim.js";

export { UserShardDO };

const CORE_MODULES: Record<string, WebAssembly.Module> = {
  "coffee_stamp_domain.core.wasm": coreWasm,
  "coffee_stamp_domain.core2.wasm": coreWasm2,
  "coffee_stamp_domain.core3.wasm": coreWasm3,
};

const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface Env {
  COFFEE_SHOP: DurableObjectNamespace<CoffeeShopDO>;
  PLATFORM: DurableObjectNamespace<PlatformDO>;
  USER_SHARD: DurableObjectNamespace<UserShardDO>;
  COFFEE_EVENTS?: Queue<GlobalOrderEvent>;
  SUPERADMIN_EMAIL?: string;
  SUPERADMIN_PASSWORD?: string;
  [key: string]: unknown;
}

type ComponentInstance = {
  handler: {
    handle(req: WasiRequest): Promise<WasiResponse>;
  };
};

export class CoffeeShopDO extends DurableObject<Env> {
  private instancePromise: Promise<ComponentInstance> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    initSchema(this.ctx.storage.sql);
  }

  private getInstance(): Promise<ComponentInstance> {
    if (!this.instancePromise) {
      const raw = {
        ...createWasiImports(this.env, () => getShopConfig(this.ctx.storage.sql)),
        ...createHostImports(this.ctx.storage.sql),
      };
      const imports: Record<string, unknown> = { ...raw };
      for (const [k, v] of Object.entries(raw)) {
        const base = k.replace(/@.*$/, "");
        if (!(base in imports)) imports[base] = v;
      }
      this.instancePromise = instantiate(
        async (path: string) => CORE_MODULES[path],
        imports,
        (module: WebAssembly.Module, importObject?: WebAssembly.Imports) =>
          WebAssembly.instantiate(module, importObject ?? {}),
      );
    }
    return this.instancePromise;
  }

  private async handleWasmRequest(request: Request): Promise<Response> {
    const bodyBytes = new Uint8Array(await request.arrayBuffer());
    const wasiReq = new WasiRequest(request, bodyBytes);
    const instance = await this.getInstance();
    const wasiRes = await instance.handler.handle(wasiReq);
    return wasiRes.toFetchResponse();
  }

  private async rebuildStaticMenu(slug: string): Promise<void> {
    const menuRes = await this.handleWasmRequest(new Request("https://internal/api/menu"));
    const cfgRes = await this.handleWasmRequest(new Request("https://internal/api/config"));
    if (!menuRes.ok || !cfgRes.ok) return;
    const menu = (await menuRes.json()) as MenuPayload;
    const cfg = (await cfgRes.json()) as { shopName?: string };
    const dyn = getShopConfig(this.ctx.storage.sql);
    const open = dyn["opening-hour"] ?? (typeof this.env["opening-hour"] === "string" ? this.env["opening-hour"] : "7");
    const close = dyn["closing-hour"] ?? (typeof this.env["closing-hour"] === "string" ? this.env["closing-hour"] : "18");
    const shopName = cfg.shopName ?? dyn["shop-name"] ?? "Coffee Shop";
    const nowIso = new Date().toISOString();
    const etag = Date.now().toString(36);
    const html = renderStaticMenuHtml(slug, shopName, { open, close }, menu, nowIso);
    const json = JSON.stringify({
      slug,
      shopName,
      etag,
      templateVersion: MENU_TEMPLATE_VERSION,
      updatedAt: nowIso,
      ...menu,
    });
    putStaticFile(this.ctx.storage.sql, "/menu.html", "text/html; charset=utf-8", html, `"${etag}"`);
    putStaticFile(this.ctx.storage.sql, "/menu.json", "application/json; charset=utf-8", json, `"${etag}"`);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const slug = request.headers.get("x-tenant") ?? "default";
    const userHdr = request.headers.get("x-user-session");
    if (userHdr) {
      try {
        hydrateUserSession(this.ctx.storage.sql, JSON.parse(userHdr));
      } catch {
        // ignore malformed header
      }
    }

    if (url.pathname === "/_internal/config" && request.method === "POST") {
      const cfg = (await request.json()) as Record<string, string>;
      setShopConfig(this.ctx.storage.sql, cfg);
      this.instancePromise = null;
      await this.rebuildStaticMenu(slug);
      return Response.json({ ok: true });
    }
    if (url.pathname === "/_internal/impersonate" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as { email?: string; tenant?: string };
      const token = mintSuperadminToken(
        this.ctx.storage.sql,
        body.tenant ?? slug,
        body.email ?? "superadmin@coffee.local",
      );
      return Response.json({ token, staffTokenKey: "coffee_staff_token" });
    }
    if (request.method === "GET" && url.pathname === "/_internal/roi") {
      const days = Number(url.searchParams.get("days") ?? "30") || 30;
      return Response.json(computeLoyaltyRoi(this.ctx.storage.sql, days));
    }
    if (request.method === "GET" && url.pathname === "/_internal/public-info") {
      return Response.json(getPublicShopInfo(this.ctx.storage.sql));
    }
    if (request.method === "POST" && url.pathname === "/_internal/seed-promo") {
      const promo = (await request.json().catch(() => null)) as {
        id?: string;
        title?: string;
        percentOff?: number;
        validDays?: number;
      } | null;
      if (promo?.id && promo.title && promo.percentOff) {
        seedLocalPromoIfEmpty(this.ctx.storage.sql, {
          id: promo.id,
          title: promo.title,
          percentOff: promo.percentOff,
          validDays: promo.validDays,
        });
      }
      return Response.json({ ok: true });
    }
    if (request.method === "GET" && url.pathname === "/api/menu/share") {
      let file = getStaticFile(this.ctx.storage.sql, "/menu.html");
      if (!file || !file.body.includes(`menu-template:${MENU_TEMPLATE_VERSION}`)) {
        await this.rebuildStaticMenu(slug);
        file = getStaticFile(this.ctx.storage.sql, "/menu.html");
      }
      const v = (file?.etag ?? "").replace(/"/g, "");
      const path = v ? `/menu/${slug}.html?v=${v}` : `/menu/${slug}.html`;
      return Response.json({ slug, etag: v, path });
    }
    if (
      request.method === "GET" &&
      (url.pathname === "/_internal/static/menu.html" || url.pathname === "/_internal/static/menu.json")
    ) {
      const filePath = url.pathname.replace("/_internal/static", "");
      let file = getStaticFile(this.ctx.storage.sql, filePath);
      const stale =
        !file ||
        (filePath === "/menu.html" && !file.body.includes(`menu-template:${MENU_TEMPLATE_VERSION}`)) ||
        (filePath === "/menu.json" && !file.body.includes(`"templateVersion":"${MENU_TEMPLATE_VERSION}"`));
      if (stale) {
        await this.rebuildStaticMenu(slug);
        file = getStaticFile(this.ctx.storage.sql, filePath);
      }
      if (!file) return new Response("Not found", { status: 404 });
      return new Response(file.body, {
        headers: {
          "content-type": file.contentType,
          etag: file.etag,
          "cache-control": "public, max-age=30, must-revalidate",
        },
      });
    }

    const res = await this.handleWasmRequest(request);
    if (res.ok && request.method === "GET" && url.pathname === "/api/analytics/trends") {
      const days = Number(url.searchParams.get("days") ?? "7") || 7;
      const body = (await res.json()) as Record<string, unknown>;
      return Response.json(
        enrichTrendsWithSegments(this.ctx.storage.sql, body, {
          days,
          drink: url.searchParams.get("drink") || undefined,
          items: url.searchParams.get("items") || undefined,
          who: url.searchParams.get("who") || undefined,
        }),
      );
    }
    if (
      res.ok &&
      request.method === "POST" &&
      (url.pathname === "/api/menu" || url.pathname.startsWith("/api/menu/"))
    ) {
      await this.rebuildStaticMenu(slug);
    }
    return res;
  }
}

export class PlatformDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS shops (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        config_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS superadmin_sessions (
        token TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS global_promos (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        percent_off INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        active INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS platform_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    const existing = this.ctx.storage.sql
      .exec(`SELECT slug FROM shops WHERE slug = 'default'`)
      .toArray();
    if (existing.length === 0) {
      const defaultName =
        typeof env["shop-name"] === "string" ? env["shop-name"] : "Roast & Ritual Coffee";
      const defaultCfg = {
        "shop-name": defaultName,
        "stamps-required":
          typeof env["stamps-required"] === "string" ? env["stamps-required"] : "8",
        "opening-hour": typeof env["opening-hour"] === "string" ? env["opening-hour"] : "7",
        "closing-hour": typeof env["closing-hour"] === "string" ? env["closing-hour"] : "18",
        "utc-offset-minutes":
          typeof env["utc-offset-minutes"] === "string" ? env["utc-offset-minutes"] : "60",
        "demo-data": typeof env["demo-data"] === "string" ? env["demo-data"] : "on",
        address: "Andrássy út 42",
        neighborhood: "Terézváros",
        city: "Budapest",
        lat: "47.5038",
        lng: "19.0628",
        tagline: "Flagship single-origin espresso & oat bar",
      };
      this.ctx.storage.sql.exec(
        `INSERT INTO shops (slug, name, config_json, created_at) VALUES ('default', ?, ?, ?)`,
        defaultName,
        JSON.stringify(defaultCfg),
        Math.floor(Date.now() / 1000),
      );
    }
  }

  private async ensureLocationsSeeded(): Promise<void> {
    const seeded = this.ctx.storage.sql
      .exec(`SELECT value FROM platform_meta WHERE key = 'demo_locations_v1'`)
      .toArray();
    if (seeded.length > 0) return;

    // Backfill location on default shop if it predates location support
    const defRows = this.ctx.storage.sql
      .exec(`SELECT config_json FROM shops WHERE slug = 'default'`)
      .toArray();
    if (defRows.length > 0) {
      const cfg = JSON.parse(String(defRows[0].config_json)) as Record<string, string>;
      if (!cfg.lat || !cfg.lng) {
        cfg.address = cfg.address || "Andrássy út 42";
        cfg.neighborhood = cfg.neighborhood || "Terézváros";
        cfg.city = cfg.city || "Budapest";
        cfg.lat = "47.5038";
        cfg.lng = "19.0628";
        cfg.tagline = cfg.tagline || "Flagship single-origin espresso & oat bar";
        this.ctx.storage.sql.exec(
          `UPDATE shops SET config_json = ? WHERE slug = 'default'`,
          JSON.stringify(cfg),
        );
      }
    }

    const demoPartners = [
      {
        slug: "danube-brew",
        name: "Danube Brew Bar",
        cfg: {
          "shop-name": "Danube Brew Bar",
          "stamps-required": "8",
          "opening-hour": "7",
          "closing-hour": "19",
          "utc-offset-minutes": "60",
          "demo-data": "on",
          address: "Bartók Béla út 28",
          neighborhood: "Újbuda",
          city: "Budapest",
          lat: "47.4812",
          lng: "19.0518",
          tagline: "Slow cold brew & riverside terrace",
        },
        promo: { id: "promo_seed_danube_20", title: "Afternoon Cold Brew 20% off", percentOff: 20 },
      },
      {
        slug: "buda-roasters",
        name: "Buda Hill Roasters",
        cfg: {
          "shop-name": "Buda Hill Roasters",
          "stamps-required": "6",
          "opening-hour": "8",
          "closing-hour": "17",
          "utc-offset-minutes": "60",
          "demo-data": "on",
          address: "Fő utca 54",
          neighborhood: "Víziváros",
          city: "Budapest",
          lat: "47.5064",
          lng: "19.0389",
          tagline: "Micro-lot light roasts · 6-stamp card",
        },
        promo: { id: "promo_seed_buda_15", title: "Morning Espresso Club 15% off", percentOff: 15 },
      },
      {
        slug: "kazinczy-cup",
        name: "Kazinczy Cup & Co.",
        cfg: {
          "shop-name": "Kazinczy Cup & Co.",
          "stamps-required": "8",
          "opening-hour": "8",
          "closing-hour": "20",
          "utc-offset-minutes": "60",
          "demo-data": "on",
          address: "Kazinczy utca 18",
          neighborhood: "Erzsébetváros",
          city: "Budapest",
          lat: "47.4981",
          lng: "19.0637",
          tagline: "Late-evening matcha, flat whites & filter",
        },
        promo: { id: "promo_seed_kazinczy_25", title: "Matcha & Specialty 25% off", percentOff: 25 },
      },
    ];

    const now = Math.floor(Date.now() / 1000);
    for (const p of demoPartners) {
      const exists = this.ctx.storage.sql
        .exec(`SELECT slug FROM shops WHERE slug = ?`, p.slug)
        .toArray();
      if (exists.length === 0) {
        this.ctx.storage.sql.exec(
          `INSERT INTO shops (slug, name, config_json, created_at) VALUES (?, ?, ?, ?)`,
          p.slug,
          p.name,
          JSON.stringify(p.cfg),
          now,
        );
        const stub = this.env.COFFEE_SHOP.get(this.env.COFFEE_SHOP.idFromName(p.slug));
        await stub.fetch(
          new Request("https://internal/_internal/config", {
            method: "POST",
            headers: { "x-tenant": p.slug },
            body: JSON.stringify(p.cfg),
          }),
        );
        await stub.fetch(
          new Request("https://internal/_internal/seed-promo", {
            method: "POST",
            headers: { "x-tenant": p.slug },
            body: JSON.stringify(p.promo),
          }),
        );
      }
    }

    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO platform_meta (key, value) VALUES ('demo_locations_v1', '1')`,
    );
  }

  private getSession(request: Request): string | null {
    const auth = request.headers.get("authorization");
    let token = auth?.startsWith("Bearer ") ? auth.slice(7).trim() : null;
    if (!token) {
      const cookie = request.headers.get("cookie") ?? "";
      const match = cookie.match(/(?:^|;\s*)cf_superadmin=([^;]+)/);
      if (match) token = decodeURIComponent(match[1]);
    }
    if (!token) return null;
    const rows = this.ctx.storage.sql
      .exec(`SELECT email, expires_at FROM superadmin_sessions WHERE token = ?`, token)
      .toArray();
    if (rows.length === 0) return null;
    if (Number(rows[0].expires_at) < Math.floor(Date.now() / 1000)) return null;
    return String(rows[0].email);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/_platform/promos" && request.method === "GET") {
      const now = Math.floor(Date.now() / 1000);
      const rows = this.ctx.storage.sql
        .exec(
          `SELECT id, title, percent_off, expires_at FROM global_promos WHERE active = 1 AND expires_at > ? ORDER BY created_at DESC`,
          now,
        )
        .toArray();
      return Response.json({
        promos: rows.map((r) => ({
          id: String(r.id),
          title: String(r.title),
          percentOff: Number(r.percent_off),
          expiresAt: Number(r.expires_at),
          scope: "global",
        })),
      });
    }

    if (path === "/_platform/shops" && request.method === "GET") {
      await this.ensureLocationsSeeded();
      const now = Math.floor(Date.now() / 1000);
      const globalRows = this.ctx.storage.sql
        .exec(
          `SELECT id, title, percent_off, expires_at FROM global_promos WHERE active = 1 AND expires_at > ? ORDER BY percent_off DESC, created_at DESC`,
          now,
        )
        .toArray();
      const globalPromos: ShopDiscount[] = globalRows.map((r) => ({
        id: String(r.id),
        title: String(r.title),
        percentOff: Number(r.percent_off),
        expiresAt: Number(r.expires_at),
        scope: "global",
      }));

      const latParam = url.searchParams.get("lat");
      const lngParam = url.searchParams.get("lng");
      const userLat = latParam !== null && latParam !== "" ? Number(latParam) : null;
      const userLng = lngParam !== null && lngParam !== "" ? Number(lngParam) : null;
      const hasCoords =
        userLat !== null && userLng !== null && Number.isFinite(userLat) && Number.isFinite(userLng);

      const discountQ = (url.searchParams.get("discount") ?? "").trim().toLowerCase();
      const minOff = Number(url.searchParams.get("minOff") ?? "0") || 0;
      const openOnly = url.searchParams.get("openOnly") === "1" || url.searchParams.get("openOnly") === "true";
      const searchQ = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const sort = url.searchParams.get("sort") || (hasCoords ? "closest" : "discount");

      const shopRows = this.ctx.storage.sql
        .exec(`SELECT slug, name, config_json, created_at FROM shops ORDER BY created_at ASC`)
        .toArray();

      const allShops = await Promise.all(
        shopRows.map(async (r) => {
          const slug = String(r.slug);
          const name = String(r.name);
          const cfg = JSON.parse(String(r.config_json)) as Record<string, string>;
          const stub = this.env.COFFEE_SHOP.get(this.env.COFFEE_SHOP.idFromName(slug));
          const infoRes = await stub
            .fetch(new Request("https://internal/_internal/public-info", { headers: { "x-tenant": slug } }))
            .catch(() => null);
          const info: PublicShopInfo =
            infoRes && infoRes.ok
              ? ((await infoRes.json()) as PublicShopInfo)
              : { activePromos: [], signatureDrinks: ["Oat Flat White", "Double Espresso", "Cold Brew"], drinkCount: 8 };

          const shopLat = cfg.lat !== undefined && cfg.lat !== "" ? Number(cfg.lat) : null;
          const shopLng = cfg.lng !== undefined && cfg.lng !== "" ? Number(cfg.lng) : null;
          const validShopCoords =
            shopLat !== null && shopLng !== null && Number.isFinite(shopLat) && Number.isFinite(shopLng);
          const distanceKm =
            hasCoords && validShopCoords ? haversineKm(userLat, userLng, shopLat, shopLng) : null;
          const walkMinutes =
            distanceKm !== null ? Math.max(1, Math.round((distanceKm / 4.8) * 60)) : null;

          const openHour = Number(cfg["opening-hour"] ?? "7");
          const closeHour = Number(cfg["closing-hour"] ?? "18");
          const offsetMins = Number(cfg["utc-offset-minutes"] ?? "60");
          const localHour = new Date((now + offsetMins * 60) * 1000).getUTCHours();
          const openNow = localHour >= openHour && localHour < closeHour;

          const discounts: ShopDiscount[] = [...info.activePromos, ...globalPromos].sort(
            (a, b) => b.percentOff - a.percentOff,
          );
          const maxDiscountPercent = discounts.reduce((m, d) => Math.max(m, d.percentOff), 0);

          return {
            slug,
            name,
            tagline: cfg.tagline || "",
            location: {
              address: cfg.address || "",
              neighborhood: cfg.neighborhood || "",
              city: cfg.city || "",
              lat: validShopCoords ? shopLat : null,
              lng: validShopCoords ? shopLng : null,
            },
            hours: { open: openHour, close: closeHour, openNow },
            stampsRequired: Number(cfg["stamps-required"] ?? "8"),
            distanceKm,
            walkMinutes,
            maxDiscountPercent,
            discounts,
            signatureDrinks: info.signatureDrinks,
            drinkCount: info.drinkCount,
            kioskUrl: `/t/${slug}/kiosk`,
            menuUrl: `/menu/${slug}.html`,
          };
        }),
      );

      // Build deduplicated network discount index before applying filters so the UI always shows all deals
      const discountMap = new Map<
        string,
        { id: string; title: string; percentOff: number; scope: "local" | "global"; shopSlugs: string[] }
      >();
      const citiesSet = new Set<string>();
      for (const s of allShops) {
        if (s.location.city) citiesSet.add(s.location.city);
        for (const d of s.discounts) {
          const key = d.scope === "global" ? `global:${d.id}` : `local:${d.title.toLowerCase()}:${d.percentOff}`;
          const existing = discountMap.get(key);
          if (existing) {
            if (!existing.shopSlugs.includes(s.slug)) existing.shopSlugs.push(s.slug);
          } else {
            discountMap.set(key, {
              id: d.id,
              title: d.title,
              percentOff: d.percentOff,
              scope: d.scope,
              shopSlugs: [s.slug],
            });
          }
        }
      }

      let filtered = allShops;
      if (discountQ) {
        filtered = filtered.filter((s) =>
          s.discounts.some(
            (d) => d.id.toLowerCase() === discountQ || d.title.toLowerCase().includes(discountQ),
          ),
        );
      }
      if (minOff > 0) {
        filtered = filtered.filter((s) => s.maxDiscountPercent >= minOff);
      }
      if (openOnly) {
        filtered = filtered.filter((s) => s.hours.openNow);
      }
      if (searchQ) {
        filtered = filtered.filter((s) => {
          const hay = [
            s.name,
            s.slug,
            s.tagline,
            s.location.address,
            s.location.neighborhood,
            s.location.city,
            ...s.signatureDrinks,
            ...s.discounts.map((d) => `${d.title} ${d.percentOff}%`),
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(searchQ);
        });
      }

      filtered.sort((a, b) => {
        if (sort === "closest" && hasCoords) {
          const da = a.distanceKm ?? Number.POSITIVE_INFINITY;
          const db = b.distanceKm ?? Number.POSITIVE_INFINITY;
          if (da !== db) return da - db;
        }
        if (sort === "discount") {
          if (b.maxDiscountPercent !== a.maxDiscountPercent) {
            return b.maxDiscountPercent - a.maxDiscountPercent;
          }
          if (hasCoords) {
            const da = a.distanceKm ?? Number.POSITIVE_INFINITY;
            const db = b.distanceKm ?? Number.POSITIVE_INFINITY;
            if (da !== db) return da - db;
          }
        }
        if (sort === "name") {
          return a.name.localeCompare(b.name);
        }
        return b.maxDiscountPercent - a.maxDiscountPercent || a.name.localeCompare(b.name);
      });

      const discountSummaries = [...discountMap.values()].sort(
        (a, b) => b.percentOff - a.percentOff || b.shopSlugs.length - a.shopSlugs.length,
      );

      return Response.json({
        shops: filtered,
        totalShops: allShops.length,
        discounts: discountSummaries,
        cities: [...citiesSet].sort(),
      });
    }

    if (path === "/admin" || path === "/admin/") {
      return new Response(ADMIN_HTML, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    if (path === "/admin/api/login" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        email?: string;
        password?: string;
      };
      const expectedEmail = this.env.SUPERADMIN_EMAIL ?? "superadmin@coffee.local";
      const expectedPass = this.env.SUPERADMIN_PASSWORD ?? "superadmin-dev-password";
      if (body.email !== expectedEmail || body.password !== expectedPass) {
        return Response.json({ error: "invalid_credentials" }, { status: 401 });
      }
      const token = crypto.randomUUID();
      const expiresAt = Math.floor(Date.now() / 1000) + 86400;
      this.ctx.storage.sql.exec(
        `INSERT INTO superadmin_sessions (token, email, expires_at) VALUES (?, ?, ?)`,
        token,
        expectedEmail,
        expiresAt,
      );
      return Response.json(
        { ok: true, email: expectedEmail, token },
        {
          headers: {
            "set-cookie": `cf_superadmin=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax`,
          },
        },
      );
    }

    if (path === "/admin/api/logout" && request.method === "POST") {
      return Response.json(
        { ok: true },
        { headers: { "set-cookie": "cf_superadmin=; Path=/; Max-Age=0; SameSite=Lax" } },
      );
    }

    const email = this.getSession(request);
    if (!email) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }

    if (path === "/admin/api/me" && request.method === "GET") {
      return Response.json({ email, role: "superadmin" });
    }

    if (path === "/admin/api/overview" && request.method === "GET") {
      const days = Number(url.searchParams.get("days") ?? "30") || 30;
      const rows = this.ctx.storage.sql
        .exec(`SELECT slug, name FROM shops ORDER BY created_at ASC`)
        .toArray();
      const perShop = await Promise.all(
        rows.map(async (r) => {
          const slug = String(r.slug);
          const name = String(r.name);
          const stub = this.env.COFFEE_SHOP.get(this.env.COFFEE_SHOP.idFromName(slug));
          const roiRes = await stub.fetch(new Request(`https://internal/_internal/roi?days=${days}`));
          const roi = (await roiRes.json()) as LoyaltyRoi;
          return { slug, name, roi };
        }),
      );
      const totals = perShop.reduce(
        (acc, s) => {
          acc.memberOrders += s.roi.memberOrders;
          acc.guestOrders += s.roi.guestOrders;
          acc.memberRevenueCents += s.roi.memberRevenueCents;
          acc.guestRevenueCents += s.roi.guestRevenueCents;
          acc.freeCoffeesCount += s.roi.freeCoffeesCount;
          acc.freeCoffeeCostCents += s.roi.freeCoffeeCostCents;
          acc.promoOrdersCount += s.roi.promoOrdersCount;
          acc.promoDiscountCostCents += s.roi.promoDiscountCostCents;
          acc.totalGiveawayCostCents += s.roi.totalGiveawayCostCents;
          return acc;
        },
        {
          memberOrders: 0,
          guestOrders: 0,
          memberRevenueCents: 0,
          guestRevenueCents: 0,
          freeCoffeesCount: 0,
          freeCoffeeCostCents: 0,
          promoOrdersCount: 0,
          promoDiscountCostCents: 0,
          totalGiveawayCostCents: 0,
        },
      );
      const roiMultiple =
        totals.totalGiveawayCostCents > 0
          ? Number((totals.memberRevenueCents / totals.totalGiveawayCostCents).toFixed(1))
          : null;
      return Response.json({ days, totals: { ...totals, roiMultiple }, shops: perShop });
    }

    if (path === "/admin/api/shops" && request.method === "GET") {
      await this.ensureLocationsSeeded();
      const rows = this.ctx.storage.sql
        .exec(`SELECT slug, name, config_json, created_at FROM shops ORDER BY created_at ASC`)
        .toArray();
      return Response.json({
        shops: rows.map((r) => ({
          slug: String(r.slug),
          name: String(r.name),
          config: JSON.parse(String(r.config_json)),
          createdAt: Number(r.created_at),
        })),
      });
    }

    if (path === "/admin/api/shops" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        slug?: string;
        name?: string;
        stampsRequired?: number;
        openingHour?: number;
        closingHour?: number;
        address?: string;
        neighborhood?: string;
        city?: string;
        lat?: number | string;
        lng?: number | string;
        tagline?: string;
      };
      const slug = (body.slug ?? "").trim().toLowerCase();
      if (!TENANT_RE.test(slug)) {
        return Response.json({ error: "invalid_slug" }, { status: 400 });
      }
      const existing = this.ctx.storage.sql
        .exec(`SELECT slug FROM shops WHERE slug = ?`, slug)
        .toArray();
      if (existing.length > 0) {
        return Response.json({ error: "shop_already_exists" }, { status: 409 });
      }
      const name = (body.name ?? slug).trim() || slug;
      const cfg: Record<string, string> = {
        "shop-name": name,
        "stamps-required": String(body.stampsRequired ?? 8),
        "opening-hour": String(body.openingHour ?? 7),
        "closing-hour": String(body.closingHour ?? 18),
        "utc-offset-minutes": "60",
        "demo-data": "on",
      };
      if (body.address?.trim()) cfg.address = body.address.trim();
      if (body.neighborhood?.trim()) cfg.neighborhood = body.neighborhood.trim();
      if (body.city?.trim()) cfg.city = body.city.trim();
      if (body.tagline?.trim()) cfg.tagline = body.tagline.trim();
      if (body.lat !== undefined && body.lat !== "" && Number.isFinite(Number(body.lat))) {
        cfg.lat = String(Number(body.lat));
      }
      if (body.lng !== undefined && body.lng !== "" && Number.isFinite(Number(body.lng))) {
        cfg.lng = String(Number(body.lng));
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO shops (slug, name, config_json, created_at) VALUES (?, ?, ?, ?)`,
        slug,
        name,
        JSON.stringify(cfg),
        Math.floor(Date.now() / 1000),
      );
      const stub = this.env.COFFEE_SHOP.get(this.env.COFFEE_SHOP.idFromName(slug));
      await stub.fetch(
        new Request("https://internal/_internal/config", {
          method: "POST",
          body: JSON.stringify(cfg),
        }),
      );
      return Response.json({ shop: { slug, name, config: cfg } }, { status: 201 });
    }

    const patchMatch = path.match(/^\/admin\/api\/shops\/([a-z0-9-]+)$/);
    if (patchMatch && request.method === "PATCH") {
      const slug = patchMatch[1];
      const rows = this.ctx.storage.sql
        .exec(`SELECT name, config_json FROM shops WHERE slug = ?`, slug)
        .toArray();
      if (rows.length === 0) return Response.json({ error: "not_found" }, { status: 404 });
      const body = (await request.json().catch(() => ({}))) as {
        name?: string;
        stampsRequired?: number;
        openingHour?: number;
        closingHour?: number;
        address?: string;
        neighborhood?: string;
        city?: string;
        lat?: number | string;
        lng?: number | string;
        tagline?: string;
      };
      const cfg = JSON.parse(String(rows[0].config_json)) as Record<string, string>;
      const name = body.name?.trim() || String(rows[0].name);
      cfg["shop-name"] = name;
      if (body.stampsRequired !== undefined) cfg["stamps-required"] = String(body.stampsRequired);
      if (body.openingHour !== undefined) cfg["opening-hour"] = String(body.openingHour);
      if (body.closingHour !== undefined) cfg["closing-hour"] = String(body.closingHour);
      if (body.address !== undefined) cfg.address = body.address.trim();
      if (body.neighborhood !== undefined) cfg.neighborhood = body.neighborhood.trim();
      if (body.city !== undefined) cfg.city = body.city.trim();
      if (body.tagline !== undefined) cfg.tagline = body.tagline.trim();
      if (body.lat !== undefined) {
        if (body.lat === "") delete cfg.lat;
        else if (Number.isFinite(Number(body.lat))) cfg.lat = String(Number(body.lat));
      }
      if (body.lng !== undefined) {
        if (body.lng === "") delete cfg.lng;
        else if (Number.isFinite(Number(body.lng))) cfg.lng = String(Number(body.lng));
      }
      this.ctx.storage.sql.exec(
        `UPDATE shops SET name = ?, config_json = ? WHERE slug = ?`,
        name,
        JSON.stringify(cfg),
        slug,
      );
      const stub = this.env.COFFEE_SHOP.get(this.env.COFFEE_SHOP.idFromName(slug));
      await stub.fetch(
        new Request("https://internal/_internal/config", {
          method: "POST",
          body: JSON.stringify(cfg),
        }),
      );
      return Response.json({ shop: { slug, name, config: cfg } });
    }

    const impMatch = path.match(/^\/admin\/api\/shops\/([a-z0-9-]+)\/impersonate$/);
    if (impMatch && request.method === "POST") {
      const slug = impMatch[1];
      const rows = this.ctx.storage.sql
        .exec(`SELECT slug FROM shops WHERE slug = ?`, slug)
        .toArray();
      if (rows.length === 0) return Response.json({ error: "not_found" }, { status: 404 });
      const stub = this.env.COFFEE_SHOP.get(this.env.COFFEE_SHOP.idFromName(slug));
      const res = await stub.fetch(
        new Request("https://internal/_internal/impersonate", {
          method: "POST",
          body: JSON.stringify({ email, tenant: slug }),
        }),
      );
      const data = (await res.json()) as { token: string; staffTokenKey: string };
      return Response.json(
        { ...data, slug, redirect: "/owner" },
        {
          headers: {
            "set-cookie": `cf_tenant=${encodeURIComponent(slug)}; Path=/; SameSite=Lax`,
          },
        },
      );
    }

    if (path === "/admin/api/promos" && request.method === "GET") {
      const rows = this.ctx.storage.sql
        .exec(`SELECT id, title, percent_off, expires_at, active FROM global_promos ORDER BY created_at DESC`)
        .toArray();
      return Response.json({
        promos: rows.map((r) => ({
          id: String(r.id),
          title: String(r.title),
          percentOff: Number(r.percent_off),
          expiresAt: Number(r.expires_at),
          active: Number(r.active) === 1,
        })),
      });
    }

    if (path === "/admin/api/promos" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        title?: string;
        percentOff?: number;
        validDays?: number;
      };
      const title = (body.title ?? "").trim();
      if (!title) return Response.json({ error: "missing_title" }, { status: 400 });
      const percentOff = Math.min(100, Math.max(1, Number(body.percentOff ?? 10)));
      const validDays = Math.min(365, Math.max(1, Number(body.validDays ?? 30)));
      const now = Math.floor(Date.now() / 1000);
      const id = `gpromo_${crypto.randomUUID().slice(0, 8)}`;
      const expiresAt = now + validDays * 86400;
      this.ctx.storage.sql.exec(
        `INSERT INTO global_promos (id, title, percent_off, expires_at, active, created_at) VALUES (?, ?, ?, ?, 1, ?)`,
        id,
        title,
        percentOff,
        expiresAt,
        now,
      );
      return Response.json({ promo: { id, title, percentOff, expiresAt, active: true } }, { status: 201 });
    }

    return Response.json({ error: "not_found" }, { status: 404 });
  }
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const km = 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number(km.toFixed(2));
}

function resolveTenant(request: Request, url: URL): string {
  const header = request.headers.get("x-tenant")?.trim().toLowerCase();
  if (header && TENANT_RE.test(header)) return header;
  const query = url.searchParams.get("tenant")?.trim().toLowerCase();
  if (query && TENANT_RE.test(query)) return query;
  const cookie = request.headers.get("cookie") ?? "";
  const match = cookie.match(/(?:^|;\s*)cf_tenant=([^;]+)/);
  if (match) {
    const val = decodeURIComponent(match[1]).trim().toLowerCase();
    if (TENANT_RE.test(val)) return val;
  }
  return "default";
}

async function dispatchUserEvent(env: Env, ev: GlobalOrderEvent): Promise<void> {
  const shard = shardNameForId(ev.subject);
  if (!shard) return;
  const stub = env.USER_SHARD.get(env.USER_SHARD.idFromName(shard));
  await stub.fetch(
    new Request("https://internal/_user/event", {
      method: "POST",
      body: JSON.stringify(ev),
    }),
  );
}

async function emitGlobalEvent(env: Env, ctx: ExecutionContext, ev: GlobalOrderEvent): Promise<void> {
  if (!ev.subject || !shardNameForId(ev.subject)) return;
  if (env.COFFEE_EVENTS) {
    await env.COFFEE_EVENTS.send(ev);
  } else {
    ctx.waitUntil(dispatchUserEvent(env, ev));
  }
}

async function introspectBearer(
  env: Env,
  authHeader: string | null,
): Promise<{
  token: string;
  subject: string;
  email: string;
  name: string;
  expiresAt: number;
  stamps: number;
  vouchers: number;
} | null> {
  if (!authHeader?.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token.startsWith("gtok_")) return null;
  const shard = shardNameForId(token);
  if (!shard) return null;
  const stub = env.USER_SHARD.get(env.USER_SHARD.idFromName(shard));
  const res = await stub.fetch(
    new Request("https://internal/_user/introspect", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  );
  if (!res.ok) return null;
  const data = (await res.json()) as { subject: string; email: string; name: string; expiresAt: number };
  return { token, ...data };
}

export default {
  async queue(batch: MessageBatch<GlobalOrderEvent>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      await dispatchUserEvent(env, msg.body);
      msg.ack();
    }
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
      const platform = env.PLATFORM.get(env.PLATFORM.idFromName("platform"));
      return platform.fetch(request);
    }

    if (request.method === "GET" && url.pathname === "/api/shops") {
      const platform = env.PLATFORM.get(env.PLATFORM.idFromName("platform"));
      const forwardUrl = new URL(request.url);
      forwardUrl.pathname = "/_platform/shops";
      return platform.fetch(new Request(forwardUrl.toString(), { method: "GET" }));
    }

    const tMatch = url.pathname.match(/^\/t\/([a-z0-9][a-z0-9-]{0,31})(\/.*)?$/);
    if (tMatch) {
      const slug = tMatch[1];
      const rest = !tMatch[2] || tMatch[2] === "/" ? "/kiosk" : tMatch[2];
      return new Response(null, {
        status: 302,
        headers: {
          location: `${url.origin}${rest}${url.search}`,
          "set-cookie": `cf_tenant=${encodeURIComponent(slug)}; Path=/; SameSite=Lax`,
        },
      });
    }

    // Shareable static menu routes (edge-cached via caches.default, invalidated on menu edits)
    const menuMatch =
      request.method === "GET"
        ? url.pathname === "/menu"
          ? [null, resolveTenant(request, url), "html"]
          : url.pathname.match(/^\/menu\/([a-z0-9][a-z0-9-]{0,31})(?:\.(html|json))?$/)
        : null;
    if (menuMatch) {
      const slug = menuMatch[1];
      const ext = menuMatch[2] === "json" ? "json" : "html";
      const v = url.searchParams.get("v");
      const cache = (caches as unknown as { default: Cache }).default;
      const cacheUrl = v
        ? `${url.origin}/menu/${slug}.${ext}?v=${encodeURIComponent(v)}&t=${MENU_TEMPLATE_VERSION}`
        : `${url.origin}/menu/${slug}.${ext}?t=${MENU_TEMPLATE_VERSION}`;
      const cacheReq = new Request(cacheUrl, { method: "GET" });
      const cached = await cache.match(cacheReq);
      if (cached) return cached;

      const stub = env.COFFEE_SHOP.get(env.COFFEE_SHOP.idFromName(slug));
      const fresh = await stub.fetch(
        new Request(`https://internal/_internal/static/menu.${ext}`, {
          headers: { "x-tenant": slug },
        }),
      );
      if (fresh.ok) {
        const toCache = fresh.clone();
        ctx.waitUntil(cache.put(cacheReq, toCache));
      }
      return fresh;
    }

    if (
      request.method === "GET" &&
      (url.pathname === "/" ||
        url.pathname === "/index.html" ||
        url.pathname === "/barista" ||
        url.pathname === "/owner" ||
        url.pathname === "/me" ||
        url.pathname === "/shops" ||
        url.pathname === "/kiosk" ||
        /^\/m\/[^/]+$/.test(url.pathname))
    ) {
      return new Response(APP_HTML, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    const tenant = resolveTenant(request, url);
    if (request.method === "GET" && url.pathname === "/api/menu/share") {
      const stub = env.COFFEE_SHOP.get(env.COFFEE_SHOP.idFromName(tenant));
      const res = await stub.fetch(
        new Request("https://internal/_internal/static/menu.json", {
          headers: { "x-tenant": tenant },
        }),
      );
      if (!res.ok) return res;
      const rawEtag = res.headers.get("etag") ?? "";
      const v = rawEtag.replace(/"/g, "");
      const path = v ? `/menu/${tenant}.html?v=${v}` : `/menu/${tenant}.html`;
      return Response.json({ slug: tenant, etag: v, path });
    }

    const stub = env.COFFEE_SHOP.get(env.COFFEE_SHOP.idFromName(tenant));

    // Global customer registration (UserShardDO + local shop card hydration)
    if (request.method === "POST" && url.pathname === "/api/register") {
      const body = (await request.json().catch(() => ({}))) as {
        name?: string;
        email?: string;
        password?: string;
      };
      if (!body.email || !body.password) {
        return Response.json({ error: "missing_fields" }, { status: 400 });
      }
      const shard = env.USER_SHARD.get(env.USER_SHARD.idFromName(shardNameForKey(body.email.trim().toLowerCase())));
      const regRes = await shard.fetch(
        new Request("https://internal/_user/register", {
          method: "POST",
          body: JSON.stringify(body),
        }),
      );
      if (!regRes.ok) return regRes;
      const user = (await regRes.json()) as { subject: string; email: string; name: string };
      return Response.json(
        {
          subject: user.subject,
          card: { id: user.subject, subject: user.subject, name: user.name, stamps: 0, vouchers: 0 },
        },
        { status: 201 },
      );
    }

    // Global customer login (UserShardDO first, fallback to shop-local staff/owner)
    if (request.method === "POST" && url.pathname === "/api/login") {
      const rawBody = await request.text();
      const body = (() => {
        try {
          return JSON.parse(rawBody) as { email?: string; password?: string };
        } catch {
          return {};
        }
      })();
      if (body.email && body.password) {
        const shard = env.USER_SHARD.get(env.USER_SHARD.idFromName(shardNameForKey(body.email.trim().toLowerCase())));
        const loginRes = await shard.fetch(
          new Request("https://internal/_user/login", {
            method: "POST",
            body: JSON.stringify(body),
          }),
        );
        if (loginRes.ok) return loginRes;
      }
      const headers = new Headers(request.headers);
      headers.set("x-tenant", tenant);
      return stub.fetch(new Request(request.url, { method: "POST", headers, body: rawBody }));
    }

    const globalUser = await introspectBearer(env, request.headers.get("authorization"));
    const headers = new Headers(request.headers);
    headers.set("x-tenant", tenant);
    if (globalUser) {
      headers.set("x-user-session", JSON.stringify(globalUser));
    }

    const res = await stub.fetch(new Request(request, { headers }));

    // Async side-effects: static menu cache invalidation + global user event pipeline
    if (
      res.ok &&
      request.method === "POST" &&
      (url.pathname === "/api/menu" || url.pathname.startsWith("/api/menu/"))
    ) {
      const cache = (caches as unknown as { default: Cache }).default;
      ctx.waitUntil(
        Promise.all([
          cache.delete(new Request(`${url.origin}/menu/${tenant}.html?t=${MENU_TEMPLATE_VERSION}`)),
          cache.delete(new Request(`${url.origin}/menu/${tenant}.json?t=${MENU_TEMPLATE_VERSION}`)),
        ]),
      );
    }

    if (
      res.ok &&
      request.method === "POST" &&
      (url.pathname === "/api/orders" ||
        /^\/api\/orders\/[^/]+\/(?:advance|approve)$/.test(url.pathname))
    ) {
      const cloned = res.clone();
      const cfgPromise = stub
        .fetch(new Request("https://internal/api/config", { headers: { "x-tenant": tenant } }))
        .then((r) => (r.ok ? (r.json() as Promise<{ shopName?: string }>) : { shopName: tenant }))
        .catch(() => ({ shopName: tenant }));
      const evPromise = (async () => {
        const data = (await cloned.json().catch(() => null)) as {
          order?: {
            id?: string;
            cardId?: string | null;
            items?: Array<{ drink: string; qty?: number }>;
            chargeCents?: number;
            discountCents?: number;
            freeCoffee?: boolean;
            status?: string;
            purchaseApprovedAt?: number | null;
            placedAt?: number;
          };
        } | null;
        const o = data?.order;
        if (!o?.id) return;
        const subject = o.cardId || globalUser?.subject || "";
        if (!subject || !shardNameForId(subject)) return;
        const cfg = await cfgPromise;
        const summary = (o.items ?? [])
          .map((i) => `${i.qty ?? 1}x ${i.drink}`)
          .join(", ");
        const evType =
          url.pathname === "/api/orders"
            ? "order.placed"
            : o.purchaseApprovedAt
              ? "purchase.approved"
              : "order.status";
        await emitGlobalEvent(env, ctx, {
          type: evType,
          subject,
          shopSlug: tenant,
          shopName: cfg.shopName ?? tenant,
          orderId: o.id,
          summary,
          chargeCents: o.chargeCents ?? 0,
          discountCents: o.discountCents ?? 0,
          freeCoffee: Boolean(o.freeCoffee),
          status: o.status ?? "queued",
          approved: Boolean(o.purchaseApprovedAt),
          placedAt: o.placedAt ?? Math.floor(Date.now() / 1000),
        });
      })();
      ctx.waitUntil(evPromise);
    }

    // Merge global profile (stamps, cross-shop orders, global promos) on /api/me/*
    if (res.ok && request.method === "GET" && globalUser) {
      if (url.pathname === "/api/me/card" || url.pathname === "/api/me/orders") {
        const shardName = shardNameForId(globalUser.subject);
        if (shardName) {
          const local = (await res.json()) as Record<string, unknown>;
          const shard = env.USER_SHARD.get(env.USER_SHARD.idFromName(shardName));
          const pRes = await shard.fetch(
            new Request(`https://internal/_user/profile?subject=${encodeURIComponent(globalUser.subject)}`),
          );
          if (pRes.ok) {
            const profile = (await pRes.json()) as {
              card: { stamps: number; vouchers: number; totalOrders: number };
              orders: unknown[];
            };
            if (url.pathname === "/api/me/card") {
              return Response.json({ ...local, global: profile.card });
            }
            return Response.json({ ...local, globalOrders: profile.orders });
          }
          return Response.json(local);
        }
      }
      if (url.pathname === "/api/me/offers") {
        const local = (await res.json()) as { offers?: unknown[] };
        const platform = env.PLATFORM.get(env.PLATFORM.idFromName("platform"));
        const gRes = await platform.fetch(new Request("https://internal/_platform/promos"));
        const gData = gRes.ok ? ((await gRes.json()) as { promos?: unknown[] }) : { promos: [] };
        return Response.json({
          offers: [...(local.offers ?? []), ...(gData.promos ?? [])],
        });
      }
    }

    return res;
  },
};
