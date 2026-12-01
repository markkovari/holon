import { DurableObject } from "cloudflare:workers";

export const USER_SHARD_COUNT = 32;

export function shardIndexForKey(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % USER_SHARD_COUNT;
}

export function shardNameForKey(key: string): string {
  return `shard-${shardIndexForKey(key)}`;
}

export function shardNameForId(id: string): string | null {
  const m = /^(?:usr|gtok)_(\d+)_/.exec(id);
  return m ? `shard-${Number(m[1]) % USER_SHARD_COUNT}` : null;
}

export interface GlobalOrderEvent {
  type: "order.placed" | "purchase.approved" | "order.status";
  subject: string;
  shopSlug: string;
  shopName: string;
  orderId: string;
  summary: string;
  chargeCents: number;
  discountCents?: number;
  freeCoffee?: boolean;
  status: string;
  approved: boolean;
  placedAt: number;
}

export class UserShardDO extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (
        email TEXT PRIMARY KEY,
        subject TEXT NOT NULL,
        name TEXT NOT NULL,
        password TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_sessions (
        token TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        email TEXT NOT NULL,
        name TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS global_cards (
        subject TEXT PRIMARY KEY,
        stamps INTEGER NOT NULL DEFAULT 0,
        vouchers INTEGER NOT NULL DEFAULT 0,
        total_orders INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS global_orders (
        id TEXT PRIMARY KEY,
        subject TEXT NOT NULL,
        shop_slug TEXT NOT NULL,
        shop_name TEXT NOT NULL,
        summary TEXT NOT NULL,
        charge_cents INTEGER NOT NULL,
        discount_cents INTEGER NOT NULL DEFAULT 0,
        free_coffee INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        approved INTEGER NOT NULL,
        placed_at INTEGER NOT NULL
      );
    `);
    try {
      this.ctx.storage.sql.exec(`ALTER TABLE global_cards ADD COLUMN saved_cents INTEGER NOT NULL DEFAULT 0`);
    } catch {
      // column already exists
    }
    try {
      this.ctx.storage.sql.exec(`ALTER TABLE global_orders ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0`);
    } catch {
      // column already exists
    }
    try {
      this.ctx.storage.sql.exec(`ALTER TABLE global_orders ADD COLUMN free_coffee INTEGER NOT NULL DEFAULT 0`);
    } catch {
      // column already exists
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const now = Math.floor(Date.now() / 1000);

    if (url.pathname === "/_user/register" && request.method === "POST") {
      const body = (await request.json()) as { email: string; password: string; name?: string };
      const email = body.email.trim().toLowerCase();
      const existing = this.ctx.storage.sql
        .exec(`SELECT subject FROM users WHERE email = ?`, email)
        .toArray();
      if (existing.length > 0) {
        return Response.json({ error: "already_exists" }, { status: 409 });
      }
      const shardIdx = shardIndexForKey(email);
      const subject = `usr_${shardIdx}_${crypto.randomUUID()}`;
      const name = (body.name ?? email.split("@")[0]).trim();
      this.ctx.storage.sql.exec(
        `INSERT INTO users (email, subject, name, password, created_at) VALUES (?, ?, ?, ?, ?)`,
        email,
        subject,
        name,
        body.password,
        now,
      );
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO global_cards (subject, stamps, vouchers, total_orders, updated_at) VALUES (?, 0, 0, 0, ?)`,
        subject,
        now,
      );
      return Response.json({ subject, email, name }, { status: 201 });
    }

    if (url.pathname === "/_user/login" && request.method === "POST") {
      const body = (await request.json()) as { email: string; password: string };
      const email = body.email.trim().toLowerCase();
      const rows = this.ctx.storage.sql
        .exec(`SELECT subject, name, password FROM users WHERE email = ?`, email)
        .toArray();
      if (rows.length === 0 || String(rows[0].password) !== body.password) {
        return Response.json({ error: "invalid_credentials" }, { status: 401 });
      }
      const subject = String(rows[0].subject);
      const name = String(rows[0].name);
      const shardIdx = shardIndexForKey(email);
      const token = `gtok_${shardIdx}_${crypto.randomUUID()}`;
      const sessionId = `gses_${crypto.randomUUID()}`;
      const expiresIn = 86400;
      this.ctx.storage.sql.exec(
        `INSERT INTO user_sessions (token, session_id, subject, email, name, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
        token,
        sessionId,
        subject,
        email,
        name,
        now + expiresIn,
      );
      return Response.json({
        access_token: token,
        refresh_token: `gref_${crypto.randomUUID()}`,
        expires_in: expiresIn,
        session_id: sessionId,
        subject,
        email,
        name,
        role: "customer",
      });
    }

    if (url.pathname === "/_user/introspect" && request.method === "POST") {
      const body = (await request.json()) as { token: string };
      const rows = this.ctx.storage.sql
        .exec(`SELECT subject, email, name, expires_at FROM user_sessions WHERE token = ?`, body.token)
        .toArray();
      if (rows.length === 0 || Number(rows[0].expires_at) < now) {
        return Response.json({ error: "invalid_token" }, { status: 401 });
      }
      const subject = String(rows[0].subject);
      const cards = this.ctx.storage.sql
        .exec(`SELECT stamps, vouchers FROM global_cards WHERE subject = ?`, subject)
        .toArray();
      return Response.json({
        subject,
        email: String(rows[0].email),
        name: String(rows[0].name),
        expiresAt: Number(rows[0].expires_at),
        stamps: Number(cards[0]?.stamps ?? 0),
        vouchers: Number(cards[0]?.vouchers ?? 0),
      });
    }

    if (url.pathname === "/_user/profile" && request.method === "GET") {
      const subject = url.searchParams.get("subject") ?? "";
      if (!subject) return Response.json({ error: "missing_subject" }, { status: 400 });
      const cards = this.ctx.storage.sql
        .exec(`SELECT stamps, vouchers, total_orders, saved_cents FROM global_cards WHERE subject = ?`, subject)
        .toArray();
      const orders = this.ctx.storage.sql
        .exec(
          `SELECT id, shop_slug, shop_name, summary, charge_cents, discount_cents, free_coffee, status, approved, placed_at
           FROM global_orders WHERE subject = ? ORDER BY placed_at DESC LIMIT 30`,
          subject,
        )
        .toArray();
      const card = cards[0]
        ? {
            stamps: Number(cards[0].stamps),
            vouchers: Number(cards[0].vouchers),
            totalOrders: Number(cards[0].total_orders),
            savedCents: Number(cards[0].saved_cents ?? 0),
          }
        : { stamps: 0, vouchers: 0, totalOrders: 0, savedCents: 0 };
      return Response.json({
        card,
        orders: orders.map((o) => ({
          id: String(o.id),
          shopSlug: String(o.shop_slug),
          shopName: String(o.shop_name),
          summary: String(o.summary),
          chargeCents: Number(o.charge_cents),
          discountCents: Number(o.discount_cents ?? 0),
          freeCoffee: Number(o.free_coffee ?? 0) === 1,
          status: String(o.status),
          approved: Number(o.approved) === 1,
          placedAt: Number(o.placed_at),
        })),
      });
    }

    if (url.pathname === "/_user/event" && request.method === "POST") {
      const ev = (await request.json()) as GlobalOrderEvent;
      if (!ev.subject) return Response.json({ ok: true });
      const existingOrder = this.ctx.storage.sql
        .exec(`SELECT approved, discount_cents FROM global_orders WHERE id = ?`, ev.orderId)
        .toArray();
      const wasApproved = existingOrder.length > 0 && Number(existingOrder[0].approved) === 1;
      const discountCents = Number(ev.discountCents ?? 0);
      const isFree = Boolean(ev.freeCoffee);

      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO global_orders (id, subject, shop_slug, shop_name, summary, charge_cents, discount_cents, free_coffee, status, approved, placed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ev.orderId,
        ev.subject,
        ev.shopSlug,
        ev.shopName,
        ev.summary,
        ev.chargeCents,
        discountCents,
        isFree ? 1 : 0,
        ev.status,
        ev.approved ? 1 : 0,
        ev.placedAt,
      );

      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO global_cards (subject, stamps, vouchers, total_orders, saved_cents, updated_at) VALUES (?, 0, 0, 0, 0, ?)`,
        ev.subject,
        now,
      );

      if (ev.type === "order.placed" && existingOrder.length === 0) {
        this.ctx.storage.sql.exec(
          `UPDATE global_cards SET total_orders = total_orders + 1, updated_at = ? WHERE subject = ?`,
          now,
          ev.subject,
        );
      }

      if (ev.approved && !wasApproved) {
        const cardRows = this.ctx.storage.sql
          .exec(`SELECT stamps, vouchers, saved_cents FROM global_cards WHERE subject = ?`, ev.subject)
          .toArray();
        let stamps = Number(cardRows[0]?.stamps ?? 0);
        let vouchers = Number(cardRows[0]?.vouchers ?? 0);
        const savedCents = Number(cardRows[0]?.saved_cents ?? 0) + discountCents;
        if (isFree) {
          vouchers = Math.max(0, vouchers - 1);
        } else {
          stamps += 1;
          if (stamps >= 8) {
            vouchers += Math.floor(stamps / 8);
            stamps = stamps % 8;
          }
        }
        this.ctx.storage.sql.exec(
          `UPDATE global_cards SET stamps = ?, vouchers = ?, saved_cents = ?, updated_at = ? WHERE subject = ?`,
          stamps,
          vouchers,
          savedCents,
          now,
          ev.subject,
        );
      }

      return Response.json({ ok: true });
    }

    return Response.json({ error: "not_found" }, { status: 404 });
  }
}
