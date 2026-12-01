import { renderSVG } from "uqr";
import type { Entry, Page } from "./gen/interfaces/records-store-store.js";
import type { Principal, TokenPair } from "./gen/interfaces/auth-identity-types.js";
import type { Event as BusEvent } from "./gen/interfaces/event-bus-bus.js";
import type {
  Event as AnalyticsEvent,
  EventFilter,
  FunnelStageResult,
  FunnelStep,
  TimeWindow,
} from "./gen/interfaces/analytics-telemetry-types.js";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function newUlid(): string {
  let time = Date.now();
  let t = "";
  for (let i = 0; i < 10; i++) {
    t = CROCKFORD[time % 32] + t;
    time = Math.floor(time / 32);
  }
  const rand = new Uint8Array(16);
  crypto.getRandomValues(rand);
  let r = "";
  for (let i = 0; i < 16; i++) {
    r += CROCKFORD[rand[i] % 32];
  }
  return t + r;
}

function nowSecs(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}

function fail(payload: unknown): never {
  throw Object.assign(new Error(JSON.stringify(payload)), { payload });
}

export function initSchema(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      data TEXT NOT NULL,
      revision INTEGER NOT NULL,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      PRIMARY KEY (collection, id)
    );
    CREATE TABLE IF NOT EXISTS record_indexes (
      collection TEXT NOT NULL,
      field TEXT NOT NULL,
      value TEXT NOT NULL,
      id TEXT NOT NULL,
      PRIMARY KEY (collection, field, value, id)
    );
    CREATE TABLE IF NOT EXISTS accounts (
      tenant TEXT NOT NULL,
      email TEXT NOT NULL,
      subject TEXT NOT NULL,
      password TEXT NOT NULL,
      PRIMARY KEY (tenant, email)
    );
    CREATE TABLE IF NOT EXISTS roles (
      tenant TEXT NOT NULL,
      subject TEXT NOT NULL,
      role TEXT NOT NULL,
      PRIMARY KEY (tenant, subject, role)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      subject TEXT NOT NULL,
      tenant TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bus_events (
      id TEXT PRIMARY KEY,
      topic TEXT NOT NULL,
      payload TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bus_acks (
      topic TEXT NOT NULL,
      grp TEXT NOT NULL,
      event_id TEXT NOT NULL,
      PRIMARY KEY (topic, grp, event_id)
    );
    CREATE TABLE IF NOT EXISTS analytics_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      name TEXT NOT NULL,
      distinct_id TEXT NOT NULL,
      timestamp_unix INTEGER NOT NULL,
      properties TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shop_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS static_files (
      path TEXT PRIMARY KEY,
      content_type TEXT NOT NULL,
      body TEXT NOT NULL,
      etag TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
}

export function putStaticFile(
  sql: SqlStorage,
  path: string,
  contentType: string,
  body: string,
  etag: string,
): void {
  sql.exec(
    `INSERT OR REPLACE INTO static_files (path, content_type, body, etag, updated_at) VALUES (?, ?, ?, ?, ?)`,
    path,
    contentType,
    body,
    etag,
    Number(nowSecs()),
  );
}

export function getStaticFile(
  sql: SqlStorage,
  path: string,
): { contentType: string; body: string; etag: string } | null {
  const rows = sql
    .exec(`SELECT content_type, body, etag FROM static_files WHERE path = ?`, path)
    .toArray();
  if (rows.length === 0) return null;
  return {
    contentType: String(rows[0].content_type),
    body: String(rows[0].body),
    etag: String(rows[0].etag),
  };
}

export function setShopConfig(sql: SqlStorage, config: Record<string, string>): void {
  for (const [k, v] of Object.entries(config)) {
    sql.exec(`INSERT OR REPLACE INTO shop_config (key, value) VALUES (?, ?)`, k, v);
  }
}

export interface LoyaltyRoi {
  memberOrders: number;
  guestOrders: number;
  memberRevenueCents: number;
  guestRevenueCents: number;
  memberGrossCents: number;
  uniqueMembers: number;
  repeatMembers: number;
  avgOrdersPerMember: number;
  avgSpendMemberCents: number;
  avgSpendGuestCents: number;
  freeCoffeesCount: number;
  freeCoffeeCostCents: number;
  promoOrdersCount: number;
  promoDiscountCostCents: number;
  totalGiveawayCostCents: number;
  netMemberRevenueCents: number;
  roiMultiple: number | null;
}

export function computeLoyaltyRoi(sql: SqlStorage, days = 7): LoyaltyRoi {
  const cutoff = Number(nowSecs()) - Math.max(1, Math.min(90, days)) * 86400;
  const rows = sql.exec(`SELECT data FROM records WHERE collection = 'orders'`).toArray();

  let memberOrders = 0;
  let guestOrders = 0;
  let memberRevenueCents = 0;
  let guestRevenueCents = 0;
  let memberGrossCents = 0;
  let freeCoffeesCount = 0;
  let freeCoffeeCostCents = 0;
  let promoOrdersCount = 0;
  let promoDiscountCostCents = 0;
  const memberCounts = new Map<string, number>();

  for (const r of rows) {
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(String(r.data));
    } catch {
      continue;
    }
    const placedAt = Number(o.placedAt ?? 0);
    if (placedAt < cutoff) continue;

    const cardId = typeof o.cardId === "string" && o.cardId ? o.cardId : null;
    const approved = o.purchaseApprovedAt !== null && o.purchaseApprovedAt !== undefined;
    const priceCents = Number(o.priceCents ?? 0);
    const discountCents = Number(o.discountCents ?? 0);
    const chargeCents = Math.max(0, priceCents - discountCents);
    const isFree = Boolean(o.freeCoffee);
    const hasPromo = typeof o.promoId === "string" && o.promoId.length > 0;

    if (cardId) {
      memberOrders += 1;
      memberCounts.set(cardId, (memberCounts.get(cardId) ?? 0) + 1);
      if (approved) {
        memberGrossCents += priceCents;
        memberRevenueCents += chargeCents;
        if (isFree) {
          freeCoffeesCount += 1;
          freeCoffeeCostCents += discountCents;
        } else if (hasPromo && discountCents > 0) {
          promoOrdersCount += 1;
          promoDiscountCostCents += discountCents;
        }
      }
    } else {
      guestOrders += 1;
      if (approved) {
        guestRevenueCents += chargeCents;
      }
    }
  }

  const uniqueMembers = memberCounts.size;
  let repeatMembers = 0;
  for (const count of memberCounts.values()) {
    if (count >= 2) repeatMembers += 1;
  }
  const totalGiveawayCostCents = freeCoffeeCostCents + promoDiscountCostCents;
  const netMemberRevenueCents = memberRevenueCents;
  const roiMultiple =
    totalGiveawayCostCents > 0
      ? Number((memberRevenueCents / totalGiveawayCostCents).toFixed(1))
      : null;

  return {
    memberOrders,
    guestOrders,
    memberRevenueCents,
    guestRevenueCents,
    memberGrossCents,
    uniqueMembers,
    repeatMembers,
    avgOrdersPerMember: uniqueMembers > 0 ? Number((memberOrders / uniqueMembers).toFixed(1)) : 0,
    avgSpendMemberCents: memberOrders > 0 ? Math.round(memberRevenueCents / memberOrders) : 0,
    avgSpendGuestCents: guestOrders > 0 ? Math.round(guestRevenueCents / guestOrders) : 0,
    freeCoffeesCount,
    freeCoffeeCostCents,
    promoOrdersCount,
    promoDiscountCostCents,
    totalGiveawayCostCents,
    netMemberRevenueCents,
    roiMultiple,
  };
}

export interface SegmentBucket {
  orders: number;
  coffees: number;
  revenueCents: number;
  discountCents: number;
}

export interface OrderSegments {
  memberFull: SegmentBucket;
  memberDiscounted: SegmentBucket;
  memberFree: SegmentBucket;
  guest: SegmentBucket;
}

function emptySegments(): OrderSegments {
  return {
    memberFull: { orders: 0, coffees: 0, revenueCents: 0, discountCents: 0 },
    memberDiscounted: { orders: 0, coffees: 0, revenueCents: 0, discountCents: 0 },
    memberFree: { orders: 0, coffees: 0, revenueCents: 0, discountCents: 0 },
    guest: { orders: 0, coffees: 0, revenueCents: 0, discountCents: 0 },
  };
}

export function enrichTrendsWithSegments(
  sql: SqlStorage,
  trend: Record<string, unknown>,
  opts: { days: number; drink?: string; items?: string; who?: string },
): Record<string, unknown> {
  const days = Math.max(1, Math.min(90, opts.days || 7));
  const offsetMins = Number(trend.utcOffsetMinutes ?? 0);
  const nowSec = Number(nowSecs());
  const localNowMs = (nowSec + offsetMins * 60) * 1000;
  const localNowDate = new Date(localNowMs);
  localNowDate.setUTCHours(0, 0, 0, 0);
  const startLocalDayMs = localNowDate.getTime() - (days - 1) * 86400 * 1000;

  const byHourMap = new Map<number, OrderSegments>();
  const byDayMap = new Map<string, OrderSegments>();

  const rows = sql.exec(`SELECT data FROM records WHERE collection = 'orders'`).toArray();
  for (const r of rows) {
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(String(r.data));
    } catch {
      continue;
    }
    const placedAt = Number(o.placedAt ?? 0);
    const localMs = (placedAt + offsetMins * 60) * 1000;
    if (localMs < startLocalDayMs) continue;

    const cardId = typeof o.cardId === "string" && o.cardId ? o.cardId : null;
    if (opts.who === "member" && !cardId) continue;
    if (opts.who === "guest" && cardId) continue;

    const orderItems = Array.isArray(o.items) ? (o.items as Array<{ drink?: string; qty?: number }>) : [];
    const totalCoffees = orderItems.reduce((a, it) => a + Number(it.qty ?? 1), 0) || Number(o.itemCount ?? 1);
    if (opts.items === "1" && totalCoffees !== 1) continue;
    if (opts.items === "2" && totalCoffees !== 2) continue;
    if (opts.items === "3+" && totalCoffees < 3) continue;

    let coffees = totalCoffees;
    if (opts.drink) {
      const match = orderItems.filter((it) => it.drink === opts.drink);
      if (match.length === 0) continue;
      coffees = match.reduce((a, it) => a + Number(it.qty ?? 1), 0);
    }

    const approved = o.purchaseApprovedAt !== null && o.purchaseApprovedAt !== undefined;
    const priceCents = Number(o.priceCents ?? 0);
    const discountCents = Number(o.discountCents ?? 0);
    const chargeCents = approved ? Math.max(0, priceCents - discountCents) : 0;
    const disc = approved ? discountCents : 0;
    const isFree = Boolean(o.freeCoffee);

    const key: keyof OrderSegments = !cardId
      ? "guest"
      : isFree
        ? "memberFree"
        : discountCents > 0
          ? "memberDiscounted"
          : "memberFull";

    const d = new Date(localMs);
    const hr = d.getUTCHours();
    const dayStr = d.toISOString().slice(0, 10);

    const hSeg = byHourMap.get(hr) ?? emptySegments();
    hSeg[key].orders += 1;
    hSeg[key].coffees += coffees;
    hSeg[key].revenueCents += chargeCents;
    hSeg[key].discountCents += disc;
    byHourMap.set(hr, hSeg);

    const dSeg = byDayMap.get(dayStr) ?? emptySegments();
    dSeg[key].orders += 1;
    dSeg[key].coffees += coffees;
    dSeg[key].revenueCents += chargeCents;
    dSeg[key].discountCents += disc;
    byDayMap.set(dayStr, dSeg);
  }

  const byHour = Array.isArray(trend.byHour)
    ? (trend.byHour as Array<Record<string, unknown>>).map((h) => ({
        ...h,
        segments: byHourMap.get(Number(h.hour)) ?? emptySegments(),
      }))
    : [];

  const byDay = Array.isArray(trend.byDay)
    ? (trend.byDay as Array<Record<string, unknown>>).map((dy) => ({
        ...dy,
        segments: byDayMap.get(String(dy.date)) ?? emptySegments(),
      }))
    : [];

  return {
    ...trend,
    byHour,
    byDay,
    loyalty: computeLoyaltyRoi(sql, days),
  };
}

export function getShopConfig(sql: SqlStorage): Record<string, string> {
  const rows = sql.exec(`SELECT key, value FROM shop_config`).toArray();
  const out: Record<string, string> = {};
  for (const r of rows) out[String(r.key)] = String(r.value);
  return out;
}

export interface ShopDiscount {
  id: string;
  title: string;
  percentOff: number;
  expiresAt: number;
  scope: "local" | "global";
}

export interface PublicShopInfo {
  activePromos: ShopDiscount[];
  signatureDrinks: string[];
  drinkCount: number;
}

const DEFAULT_SIGNATURE_DRINKS = ["Oat Flat White", "Double Espresso", "Cold Brew"];

export function getPublicShopInfo(sql: SqlStorage): PublicShopInfo {
  const now = Number(nowSecs());
  const promoRows = sql.exec(`SELECT data FROM records WHERE collection = 'promos'`).toArray();
  const activePromos: ShopDiscount[] = [];
  for (const r of promoRows) {
    try {
      const p = JSON.parse(String(r.data)) as {
        id?: string;
        title?: string;
        percentOff?: number;
        expiresAt?: number;
        sentAt?: number | null;
        ended?: boolean;
      };
      if (!p.id || !p.title || p.ended) continue;
      if (p.sentAt === null || p.sentAt === undefined) continue;
      const exp = Number(p.expiresAt ?? 0);
      if (exp > 0 && exp <= now) continue;
      activePromos.push({
        id: p.id,
        title: p.title,
        percentOff: Number(p.percentOff ?? 0),
        expiresAt: exp,
        scope: "local",
      });
    } catch {
      // skip malformed record
    }
  }
  activePromos.sort((a, b) => b.percentOff - a.percentOff);

  const menuRows = sql.exec(`SELECT data FROM records WHERE collection = 'menu'`).toArray();
  const drinks: string[] = [];
  for (const r of menuRows) {
    try {
      const m = JSON.parse(String(r.data)) as { name?: string; hidden?: boolean };
      if (m.name && !m.hidden) drinks.push(m.name);
    } catch {
      // skip malformed record
    }
  }
  return {
    activePromos,
    signatureDrinks: drinks.length > 0 ? drinks.slice(0, 3) : DEFAULT_SIGNATURE_DRINKS,
    drinkCount: drinks.length > 0 ? drinks.length : 8,
  };
}

export function seedLocalPromoIfEmpty(
  sql: SqlStorage,
  promo: { id: string; title: string; percentOff: number; validDays?: number },
): void {
  const existing = sql.exec(`SELECT COUNT(*) AS n FROM records WHERE collection = 'promos'`).toArray();
  if (Number(existing[0]?.n ?? 0) > 0) return;
  const now = Number(nowSecs());
  const expiresAt = now + (promo.validDays ?? 60) * 86400;
  const data = JSON.stringify({
    id: promo.id,
    title: promo.title,
    percentOff: promo.percentOff,
    createdAt: now,
    expiresAt,
    sentAt: now,
    ended: false,
    recipients: 0,
    usedBy: [],
  });
  sql.exec(
    `INSERT OR IGNORE INTO records (collection, id, data, revision, created, updated) VALUES ('promos', ?, ?, 1, ?, ?)`,
    promo.id,
    data,
    now,
    now,
  );
}

export function mintSuperadminToken(sql: SqlStorage, tenant: string, email = "superadmin@coffee.local"): string {
  const subject = `superadmin:${email}`;
  sql.exec(
    `INSERT OR IGNORE INTO accounts (tenant, email, subject, password) VALUES (?, ?, ?, ?)`,
    "coffee",
    email,
    subject,
    "__superadmin__",
  );
  sql.exec(`INSERT OR IGNORE INTO roles (tenant, subject, role) VALUES (?, ?, 'owner')`, "coffee", subject);
  sql.exec(`INSERT OR IGNORE INTO roles (tenant, subject, role) VALUES (?, ?, 'barista')`, "coffee", subject);
  const token = `tok_${newUlid()}`;
  const sessionId = `ses_${newUlid()}`;
  const expiresAt = Number(nowSecs() + 86400n);
  sql.exec(
    `INSERT INTO sessions (token, session_id, subject, tenant, expires_at) VALUES (?, ?, ?, ?, ?)`,
    token,
    sessionId,
    subject,
    "coffee",
    expiresAt,
  );
  // Also record in staff table if coffee-stamp-domain uses records("staff")
  const existingStaff = sql
    .exec(`SELECT id FROM records WHERE collection = 'staff' AND id = ?`, subject)
    .toArray();
  if (existingStaff.length === 0) {
    const ts = Number(nowSecs());
    const data = JSON.stringify({ id: subject, subject, name: "Superadmin", email, role: "owner" });
    sql.exec(
      `INSERT OR IGNORE INTO records (collection, id, data, revision, created, updated) VALUES ('staff', ?, ?, 1, ?, ?)`,
      subject,
      data,
      ts,
      ts,
    );
    sql.exec(
      `INSERT OR IGNORE INTO record_indexes (collection, field, value, id) VALUES ('staff', 'subject', ?, ?)`,
      JSON.stringify(subject),
      subject,
    );
  }
  void tenant;
  return token;
}

export function hydrateUserSession(
  sql: SqlStorage,
  user: {
    token: string;
    subject: string;
    email: string;
    name: string;
    expiresAt: number;
    stamps?: number;
    vouchers?: number;
  },
): void {
  sql.exec(
    `INSERT OR IGNORE INTO accounts (tenant, email, subject, password) VALUES ('coffee', ?, ?, '__global__')`,
    user.email,
    user.subject,
  );
  sql.exec(
    `INSERT OR IGNORE INTO roles (tenant, subject, role) VALUES ('coffee', ?, 'customer')`,
    user.subject,
  );
  sql.exec(
    `INSERT OR REPLACE INTO sessions (token, session_id, subject, tenant, expires_at) VALUES (?, ?, ?, 'coffee', ?)`,
    user.token,
    `gses_${user.subject}`,
    user.subject,
    user.expiresAt,
  );
  const existingUser = sql
    .exec(`SELECT id FROM records WHERE collection = 'users' AND id = ?`, user.subject)
    .toArray();
  if (existingUser.length === 0) {
    const ts = Number(nowSecs());
    const userData = JSON.stringify({
      id: user.subject,
      subject: user.subject,
      name: user.name,
      email: user.email,
      role: "customer",
      createdAt: ts,
    });
    sql.exec(
      `INSERT OR IGNORE INTO records (collection, id, data, revision, created, updated) VALUES ('users', ?, ?, 1, ?, ?)`,
      user.subject,
      userData,
      ts,
      ts,
    );
    sql.exec(
      `INSERT OR IGNORE INTO record_indexes (collection, field, value, id) VALUES ('users', 'subject', ?, ?)`,
      JSON.stringify(user.subject),
      user.subject,
    );
  }
  // Ensure a local customer card exists in this shop for coffee-stamp-domain
  const existing = sql
    .exec(`SELECT id, data, revision FROM records WHERE collection = 'cards' AND id = ?`, user.subject)
    .toArray();
  const ts = Number(nowSecs());
  if (existing.length === 0) {
    const cardData = JSON.stringify({
      id: user.subject,
      customerName: user.name,
      email: user.email,
      stamps: user.stamps ?? 0,
      totalStampsEarned: user.stamps ?? 0,
      freeCoffeesEarned: user.vouchers ?? 0,
      freeCoffeesRedeemed: 0,
      createdAt: ts,
      subject: user.subject,
    });
    sql.exec(
      `INSERT OR IGNORE INTO records (collection, id, data, revision, created, updated) VALUES ('cards', ?, ?, 1, ?, ?)`,
      user.subject,
      cardData,
      ts,
      ts,
    );
    for (const [f, v] of [
      ["id", user.subject],
      ["email", user.email],
      ["subject", user.subject],
    ]) {
      sql.exec(
        `INSERT OR IGNORE INTO record_indexes (collection, field, value, id) VALUES ('cards', ?, ?, ?)`,
        f,
        JSON.stringify(v),
        user.subject,
      );
    }
  } else if (user.stamps !== undefined || user.vouchers !== undefined) {
    const cur = JSON.parse(String(existing[0].data)) as Record<string, unknown>;
    const gStamps = user.stamps ?? Number(cur.stamps ?? 0);
    const gVouchers = user.vouchers ?? 0;
    const redeemed = Number(cur.freeCoffeesRedeemed ?? 0);
    if (Number(cur.stamps ?? 0) < gStamps || Number(cur.freeCoffeesEarned ?? 0) < gVouchers + redeemed) {
      cur.stamps = Math.max(Number(cur.stamps ?? 0), gStamps);
      cur.freeCoffeesEarned = Math.max(Number(cur.freeCoffeesEarned ?? 0), gVouchers + redeemed);
      sql.exec(
        `UPDATE records SET data = ?, updated = ? WHERE collection = 'cards' AND id = ?`,
        JSON.stringify(cur),
        ts,
        user.subject,
      );
    }
  }
}

function toEntry(row: Record<string, SqlStorageValue>): Entry {
  return {
    id: String(row.id),
    data: String(row.data),
    revision: BigInt(Number(row.revision)),
    created: BigInt(Number(row.created)),
    updated: BigInt(Number(row.updated)),
  };
}

export function createHostImports(sql: SqlStorage) {
  function getRoles(tenant: string, subject: string): string[] {
    const rows = sql
      .exec(`SELECT role FROM roles WHERE tenant = ? AND subject = ?`, tenant, subject)
      .toArray();
    return rows.map((r) => String(r.role));
  }

  function indexRecord(collection: string, id: string, parsed: Record<string, unknown>, fields: string[]) {
    sql.exec(`DELETE FROM record_indexes WHERE collection = ? AND id = ?`, collection, id);
    for (const f of fields) {
      const val = parsed[f];
      if (val !== undefined && val !== null) {
        sql.exec(
          `INSERT OR IGNORE INTO record_indexes (collection, field, value, id) VALUES (?, ?, ?, ?)`,
          collection,
          f,
          JSON.stringify(val),
          id,
        );
      }
    }
  }

  return {
    "id:generate/generator@0.1.0": {
      ulid: newUlid,
    },
    "qr:encode/encoder@0.1.0": {
      svg: (data: string, level: "low" | "medium" | "quartile" | "high", quietZone: number) => {
        const eccMap = { low: "L", medium: "M", quartile: "Q", high: "H" } as const;
        return renderSVG(data, {
          ecc: eccMap[level] ?? "M",
          border: quietZone,
        });
      },
    },
    "mail:send/sender@0.1.0": {
      send: () => fail({ tag: "not-configured", val: "no mail gateway in local Worker" }),
    },
    "records:store/store@0.1.0": {
      create: (collection: string, data: string, indexFields: string[]): Entry => {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(data);
        } catch (e) {
          fail({ tag: "invalid-json", val: String(e) });
        }
        const id = typeof parsed.id === "string" && parsed.id ? parsed.id : newUlid();
        const ts = Number(nowSecs());
        sql.exec(
          `INSERT OR REPLACE INTO records (collection, id, data, revision, created, updated) VALUES (?, ?, ?, 1, ?, ?)`,
          collection,
          id,
          data,
          ts,
          ts,
        );
        indexRecord(collection, id, parsed, indexFields);
        return {
          id,
          data,
          revision: 1n,
          created: BigInt(ts),
          updated: BigInt(ts),
        };
      },
      update: (collection: string, id: string, data: string, expectedRevision: bigint): Entry => {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(data);
        } catch (e) {
          fail({ tag: "invalid-json", val: String(e) });
        }
        const existing = sql
          .exec(`SELECT revision, created FROM records WHERE collection = ? AND id = ?`, collection, id)
          .toArray();
        if (existing.length === 0) {
          fail({ tag: "not-found" });
        }
        const curRev = BigInt(Number(existing[0].revision));
        if (expectedRevision !== 0n && curRev !== expectedRevision) {
          fail({ tag: "revision-conflict", val: curRev });
        }
        const nextRev = Number(curRev + 1n);
        const ts = Number(nowSecs());
        sql.exec(
          `UPDATE records SET data = ?, revision = ?, updated = ? WHERE collection = ? AND id = ?`,
          data,
          nextRev,
          ts,
          collection,
          id,
        );
        const indexedFields = sql
          .exec(`SELECT DISTINCT field FROM record_indexes WHERE collection = ? AND id = ?`, collection, id)
          .toArray()
          .map((r) => String(r.field));
        indexRecord(collection, id, parsed, indexedFields);
        return {
          id,
          data,
          revision: BigInt(nextRev),
          created: BigInt(Number(existing[0].created)),
          updated: BigInt(ts),
        };
      },
      delete: (collection: string, id: string): void => {
        const res = sql.exec(`DELETE FROM records WHERE collection = ? AND id = ?`, collection, id);
        sql.exec(`DELETE FROM record_indexes WHERE collection = ? AND id = ?`, collection, id);
        if (res.rowsWritten === 0) fail({ tag: "not-found" });
      },
      listRecords: (collection: string, limit: number, after: string): Page => {
        const lim = limit > 0 ? limit : 100;
        const rows = after
          ? sql
              .exec(
                `SELECT id, data, revision, created, updated FROM records WHERE collection = ? AND id > ? ORDER BY id ASC LIMIT ?`,
                collection,
                after,
                lim + 1,
              )
              .toArray()
          : sql
              .exec(
                `SELECT id, data, revision, created, updated FROM records WHERE collection = ? ORDER BY id ASC LIMIT ?`,
                collection,
                lim + 1,
              )
              .toArray();
        const hasMore = rows.length > lim;
        const slice = hasMore ? rows.slice(0, lim) : rows;
        return {
          entries: slice.map(toEntry),
          next: hasMore ? String(slice[slice.length - 1].id) : "",
        };
      },
      findBy: (collection: string, field: string, value: string): Array<Entry> => {
        let parsedNeedle: unknown = value;
        try {
          parsedNeedle = JSON.parse(value);
        } catch {
          // value was not JSON-encoded
        }
        const rows = sql
          .exec(
            `SELECT r.id, r.data, r.revision, r.created, r.updated
             FROM records r
             JOIN record_indexes i ON r.collection = i.collection AND r.id = i.id
             WHERE i.collection = ? AND i.field = ? AND (i.value = ? OR i.value = ?)`,
            collection,
            field,
            value,
            JSON.stringify(parsedNeedle),
          )
          .toArray();
        if (rows.length > 0) return rows.map(toEntry);
        // Fallback scan for fields not explicitly indexed at create time
        const all = sql
          .exec(`SELECT id, data, revision, created, updated FROM records WHERE collection = ?`, collection)
          .toArray();
        return all
          .filter((r) => {
            try {
              const obj = JSON.parse(String(r.data));
              return obj[field] === parsedNeedle || String(obj[field] ?? "") === value;
            } catch {
              return false;
            }
          })
          .map(toEntry);
      },
    },
    "auth:identity/accounts@0.1.0": {
      register: (email: string, password: string, tenant: string): Principal => {
        const existing = sql
          .exec(`SELECT subject FROM accounts WHERE tenant = ? AND email = ?`, tenant, email)
          .toArray();
        if (existing.length > 0) fail({ tag: "already-exists" });
        const subject = newUlid();
        sql.exec(
          `INSERT INTO accounts (tenant, email, subject, password) VALUES (?, ?, ?, ?)`,
          tenant,
          email,
          subject,
          password,
        );
        return {
          subject,
          tenant,
          roles: getRoles(tenant, subject),
          scopes: [],
          expiresAt: nowSecs() + 86400n,
        };
      },
      login: (email: string, password: string, tenant: string): TokenPair => {
        const rows = sql
          .exec(`SELECT subject, password FROM accounts WHERE tenant = ? AND email = ?`, tenant, email)
          .toArray();
        if (rows.length === 0 || String(rows[0].password) !== password) {
          fail({ tag: "invalid-credentials" });
        }
        const subject = String(rows[0].subject);
        const token = `tok_${newUlid()}`;
        const sessionId = `ses_${newUlid()}`;
        const expiresAt = Number(nowSecs() + 86400n);
        sql.exec(
          `INSERT INTO sessions (token, session_id, subject, tenant, expires_at) VALUES (?, ?, ?, ?, ?)`,
          token,
          sessionId,
          subject,
          tenant,
          expiresAt,
        );
        return { accessToken: token, refreshToken: `ref_${newUlid()}`, expiresIn: 86400n, sessionId };
      },
    },
    "auth:identity/rbac@0.1.0": {
      assignRole: (tenant: string, subject: string, role: string): void => {
        sql.exec(`INSERT OR IGNORE INTO roles (tenant, subject, role) VALUES (?, ?, ?)`, tenant, subject, role);
      },
      rolesFor: (tenant: string, subject: string): string[] => getRoles(tenant, subject),
    },
    "auth:identity/session@0.1.0": {
      issue: (p: Principal): TokenPair => {
        const token = `tok_${newUlid()}`;
        const sessionId = `ses_${newUlid()}`;
        const expiresAt = Number(p.expiresAt > 0n ? p.expiresAt : nowSecs() + 86400n);
        sql.exec(
          `INSERT INTO sessions (token, session_id, subject, tenant, expires_at) VALUES (?, ?, ?, ?, ?)`,
          token,
          sessionId,
          p.subject,
          p.tenant,
          expiresAt,
        );
        return { accessToken: token, refreshToken: `ref_${newUlid()}`, expiresIn: 86400n, sessionId };
      },
      revoke: (sessionId: string): void => {
        sql.exec(`DELETE FROM sessions WHERE session_id = ? OR token = ?`, sessionId, sessionId);
      },
    },
    "auth:identity/authorizer@0.1.0": {
      introspect: (token: string): Principal => {
        const rows = sql
          .exec(`SELECT subject, tenant, expires_at FROM sessions WHERE token = ?`, token)
          .toArray();
        if (rows.length === 0) fail({ tag: "invalid-token", val: "unknown token" });
        const exp = BigInt(Number(rows[0].expires_at));
        if (exp < nowSecs()) fail({ tag: "expired" });
        const subject = String(rows[0].subject);
        const tenant = String(rows[0].tenant);
        return {
          subject,
          tenant,
          roles: getRoles(tenant, subject),
          scopes: [],
          expiresAt: exp,
        };
      },
    },
    "auth:identity/types@0.1.0": {},
    "event:bus/bus@0.1.0": {
      publish: (topic: string, payload: Uint8Array): string => {
        const id = newUlid();
        const b64 = btoa(String.fromCharCode(...payload));
        sql.exec(
          `INSERT INTO bus_events (id, topic, payload, at) VALUES (?, ?, ?, ?)`,
          id,
          topic,
          b64,
          Number(nowSecs()),
        );
        return id;
      },
      poll: (topic: string, group: string, max: number): Array<BusEvent> => {
        const rows = sql
          .exec(
            `SELECT id, topic, payload, at FROM bus_events
             WHERE topic = ? AND id NOT IN (SELECT event_id FROM bus_acks WHERE topic = ? AND grp = ?)
             ORDER BY id ASC LIMIT ?`,
            topic,
            topic,
            group,
            max > 0 ? max : 100,
          )
          .toArray();
        return rows.map((r) => {
          const bin = atob(String(r.payload));
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return {
            id: String(r.id),
            topic: String(r.topic),
            payload: bytes,
            at: BigInt(Number(r.at)),
          };
        });
      },
      ack: (topic: string, group: string, ids: string[]): void => {
        for (const id of ids) {
          sql.exec(
            `INSERT OR IGNORE INTO bus_acks (topic, grp, event_id) VALUES (?, ?, ?)`,
            topic,
            group,
            id,
          );
        }
      },
      pending: (topic: string, group: string): bigint => {
        const rows = sql
          .exec(
            `SELECT COUNT(*) AS c FROM bus_events
             WHERE topic = ? AND id NOT IN (SELECT event_id FROM bus_acks WHERE topic = ? AND grp = ?)`,
            topic,
            topic,
            group,
          )
          .toArray();
        return BigInt(Number(rows[0]?.c ?? 0));
      },
      topics: (): string[] => {
        return sql
          .exec(`SELECT DISTINCT topic FROM bus_events`)
          .toArray()
          .map((r) => String(r.topic));
      },
    },
    "analytics:telemetry/ingest@0.1.0": {
      captureBatch: (events: Array<AnalyticsEvent>): number => {
        for (const ev of events) {
          sql.exec(
            `INSERT INTO analytics_events (project, name, distinct_id, timestamp_unix, properties) VALUES (?, ?, ?, ?, ?)`,
            ev.project,
            ev.name,
            ev.distinctId,
            Number(ev.timestampUnix),
            JSON.stringify(ev.properties),
          );
        }
        return events.length;
      },
    },
    "analytics:telemetry/query@0.1.0": {
      count: (filter: EventFilter): bigint => {
        const rows = sql
          .exec(
            `SELECT COUNT(*) AS c FROM analytics_events WHERE project = ? AND name = ?`,
            filter.project,
            filter.eventName,
          )
          .toArray();
        return BigInt(Number(rows[0]?.c ?? 0));
      },
      funnel: (project: string, steps: Array<FunnelStep>, _window: TimeWindow): Array<FunnelStageResult> => {
        let firstCount = 0;
        return steps.map((step, idx) => {
          const rows = sql
            .exec(
              `SELECT COUNT(*) AS c, COUNT(DISTINCT distinct_id) AS u FROM analytics_events WHERE project = ? AND name = ?`,
              project,
              step.eventName,
            )
            .toArray();
          const c = Number(rows[0]?.c ?? 0);
          const u = Number(rows[0]?.u ?? 0);
          if (idx === 0) firstCount = c;
          return {
            eventName: step.eventName,
            count: BigInt(c),
            uniqueUsers: BigInt(u),
            conversionRate: firstCount > 0 ? c / firstCount : 0,
          };
        });
      },
    },
    "analytics:telemetry/types@0.1.0": {},
  };
}
