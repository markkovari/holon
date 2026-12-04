import test from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.COFFEE_URL ?? "http://127.0.0.1:8787";

async function api(path, { method = "GET", body, token, tenant, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers["authorization"] = `Bearer ${token}`;
  if (tenant) headers["x-tenant"] = tenant;
  if (cookie) headers["cookie"] = cookie;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON response (e.g. HTML)
  }
  return { status: res.status, text, json, headers: res.headers };
}

test("coffee-stamp full e2e on Cloudflare Workers (DO SQLite)", async () => {
  const suffix = Date.now();

  // 1. Health, config, UI
  const health = await api("/health");
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);

  const cfg = await api("/api/config");
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.shopName, "Roast & Ritual Coffee");

  const ui = await api("/");
  assert.equal(ui.status, 200);
  assert.match(ui.text, /<html/i);

  const mePage = await api("/me");
  assert.equal(mePage.status, 200);
  assert.match(mePage.text, /<html/i);

  const shopsPage = await api("/shops");
  assert.equal(shopsPage.status, 200);
  assert.match(shopsPage.text, /<html/i);

  const kioskPage = await api("/kiosk");
  assert.equal(kioskPage.status, 200);
  assert.match(kioskPage.text, /<html/i);

  // 2. Staff bootstrap (or already bootstrapped in persistent DO), then login
  const boot = await api("/api/staff/bootstrap", {
    method: "POST",
    body: { name: "Owner", email: "owner@coffee.local", password: "secret-password-1" },
  });
  assert.ok(boot.status === 201 || boot.status === 409, `unexpected bootstrap: ${boot.status} ${boot.text}`);
  const ownerLogin = await api("/api/login", {
    method: "POST",
    body: { email: "owner@coffee.local", password: "secret-password-1" },
  });
  assert.equal(ownerLogin.status, 200, `owner login failed: ${ownerLogin.text}`);
  const ownerToken = ownerLogin.json.access_token;
  assert.ok(ownerToken);

  // 3. Register barista
  const baristaEmail = `barista-${suffix}@coffee.local`;
  const baristaCreate = await api("/api/staff", {
    method: "POST",
    token: ownerToken,
    body: { name: "Sam Barista", email: baristaEmail, password: "barista-pass-1", role: "barista" },
  });
  assert.equal(baristaCreate.status, 201, baristaCreate.text);

  const baristaLogin = await api("/api/login", {
    method: "POST",
    body: { email: baristaEmail, password: "barista-pass-1" },
  });
  assert.equal(baristaLogin.status, 200);
  const baristaToken = baristaLogin.json.access_token;

  // 4. Register customer
  const custEmail = `maya-${suffix}@coffee.local`;
  const reg = await api("/api/register", {
    method: "POST",
    body: { name: "Maya", email: custEmail, password: "customer-pass-1" },
  });
  assert.equal(reg.status, 201, reg.text);

  const custLogin = await api("/api/login", {
    method: "POST",
    body: { email: custEmail, password: "customer-pass-1" },
  });
  assert.equal(custLogin.status, 200);
  const custToken = custLogin.json.access_token;

  // 5. Kiosk sign-in QR pairing
  const pair = await api("/api/kiosk/pair", {
    method: "POST",
    body: { origin: BASE },
  });
  assert.equal(pair.status, 201, pair.text);
  assert.ok(pair.json.id);
  assert.match(pair.json.qrSvg, /<svg[\s\S]*<path/);

  const pollPending = await api(`/api/kiosk/pair/${pair.json.id}`);
  assert.equal(pollPending.status, 200, pollPending.text);
  assert.equal(pollPending.json.status, "pending");
  assert.equal(pollPending.json.kind, "signin");

  const phonePage = await api(`/m/${pair.json.id}`);
  assert.equal(phonePage.status, 200);
  assert.match(phonePage.text, /<html/i);

  const approveSignin = await api(`/api/kiosk/pair/${pair.json.id}/approve`, {
    method: "POST",
    token: custToken,
    body: { approve: true },
  });
  assert.equal(approveSignin.status, 200, approveSignin.text);

  const pollApproved = await api(`/api/kiosk/pair/${pair.json.id}`);
  assert.equal(pollApproved.status, 200);
  assert.equal(pollApproved.json.status, "approved");
  assert.ok(pollApproved.json.access_token);

  const pollConsumed = await api(`/api/kiosk/pair/${pair.json.id}`);
  assert.equal(pollConsumed.status, 200);
  assert.equal(pollConsumed.json.status, "consumed");

  // 6. Menu & guest order + QR bind + reset ("Not you?") + re-bind + close
  const menu = await api("/api/menu");
  assert.equal(menu.status, 200);
  assert.ok(menu.json.drinks.length >= 5);

  const orderRes = await api("/api/orders", {
    method: "POST",
    body: { items: [{ drink: "Oat Flat White", qty: 1 }], name: "Guest" },
  });
  assert.equal(orderRes.status, 201, orderRes.text);
  const orderId = orderRes.json.order.id;
  const bindId = orderRes.json.bind.id;

  const bindPoll = await api(`/api/kiosk/pair/${bindId}`);
  assert.equal(bindPoll.status, 200, bindPoll.text);
  assert.equal(bindPoll.json.status, "pending");
  assert.equal(bindPoll.json.kind, "order");

  const bindApprove = await api(`/api/kiosk/pair/${bindId}/approve`, {
    method: "POST",
    token: custToken,
    body: { approve: true },
  });
  assert.equal(bindApprove.status, 200, bindApprove.text);

  const reset = await api(`/api/kiosk/pair/${bindId}/reset`, { method: "POST" });
  assert.equal(reset.status, 200, reset.text);
  const newBindId = reset.json.bind.id;
  assert.notEqual(newBindId, bindId);

  const rebind = await api(`/api/kiosk/pair/${newBindId}/approve`, {
    method: "POST",
    token: custToken,
    body: { approve: true },
  });
  assert.equal(rebind.status, 200, rebind.text);

  const closeBind = await api(`/api/kiosk/pair/${newBindId}/close`, { method: "POST" });
  assert.equal(closeBind.status, 200);

  // 7. Barista advances order: queued -> brewing -> ready -> picked_up (auto-approves)
  for (const expected of ["brewing", "ready", "picked_up"]) {
    const adv = await api(`/api/orders/${orderId}/advance`, {
      method: "POST",
      token: baristaToken,
    });
    assert.equal(adv.status, 200, adv.text);
    assert.equal(adv.json.order.status, expected);
  }

  // 8. Customer earned 1 stamp
  const card = await api("/api/me/card", { token: custToken });
  assert.equal(card.status, 200);
  assert.equal(card.json.card.stamps, 1);

  // 9. Event-driven analytics drained inline (no /api/tick needed)
  const analytics = await api("/api/analytics", { token: ownerToken });
  assert.equal(analytics.status, 200, analytics.text);
  assert.equal(analytics.json.drainedNow, 0);

  const events = await api("/api/events", { token: ownerToken });
  assert.equal(events.status, 200);
  assert.equal(events.json.pending, 0);
  assert.ok(events.json.events.length > 0);

  const trends = await api("/api/analytics/trends?days=7", { token: ownerToken });
  assert.equal(trends.status, 200, trends.text);
  assert.ok(trends.json.summary.orders >= 1);
  assert.ok(trends.json.loyalty);
  assert.ok(typeof trends.json.loyalty.memberRevenueCents === "number");
  assert.ok(typeof trends.json.loyalty.freeCoffeeCostCents === "number");
  assert.ok(typeof trends.json.loyalty.promoDiscountCostCents === "number");
  assert.ok(Array.isArray(trends.json.byHour) && trends.json.byHour[0]?.segments?.memberFull);
  assert.ok(Array.isArray(trends.json.byDay) && trends.json.byDay[0]?.segments?.guest);
});

test("multi-tenancy isolation and superadmin impersonation", async () => {
  const slug = `shop-${Date.now()}`;

  const adminPage = await api("/admin");
  assert.equal(adminPage.status, 200);
  assert.match(adminPage.text, /Coffee Platform Superadmin/);

  const unauth = await api("/admin/api/shops");
  assert.equal(unauth.status, 401);

  const login = await api("/admin/api/login", {
    method: "POST",
    body: { email: "superadmin@coffee.local", password: "superadmin-dev-password" },
  });
  assert.equal(login.status, 200, login.text);
  const adminToken = login.json.token;

  const created = await api("/admin/api/shops", {
    method: "POST",
    token: adminToken,
    body: { slug, name: "Blue Bottle Test", stampsRequired: 5 },
  });
  assert.equal(created.status, 201, created.text);

  // Per-tenant config isolation
  const shopCfg = await api("/api/config", { tenant: slug });
  assert.equal(shopCfg.status, 200);
  assert.equal(shopCfg.json.shopName, "Blue Bottle Test");
  assert.equal(shopCfg.json.stampsRequired, 5);

  const defaultCfg = await api("/api/config", { tenant: "default" });
  assert.equal(defaultCfg.status, 200);
  assert.equal(defaultCfg.json.shopName, "Roast & Ritual Coffee");
  assert.equal(defaultCfg.json.stampsRequired, 8);

  // Superadmin impersonates owner in the new shop and edits its menu
  const imp = await api(`/admin/api/shops/${slug}/impersonate`, {
    method: "POST",
    token: adminToken,
  });
  assert.equal(imp.status, 200, imp.text);
  const shopOwnerToken = imp.json.token;
  assert.ok(shopOwnerToken);

  const customDrink = `Matcha Tonic ${Date.now()}`;
  const addMenu = await api("/api/menu", {
    method: "POST",
    token: shopOwnerToken,
    tenant: slug,
    body: { name: customDrink, priceCents: 650, category: "Cold" },
  });
  assert.equal(addMenu.status, 201, addMenu.text);

  // New drink exists in tenant shop, NOT in default shop
  const shopMenu = await api("/api/menu", { tenant: slug });
  assert.ok(shopMenu.json.drinks.some((d) => d.name === customDrink));

  const defaultMenu = await api("/api/menu", { tenant: "default" });
  assert.ok(!defaultMenu.json.drinks.some((d) => d.name === customDrink));

  // Shareable static menu HTML & JSON reflect the owner's update
  const staticHtml = await api(`/menu/${slug}.html`);
  assert.equal(staticHtml.status, 200);
  assert.ok(staticHtml.headers.get("etag"));
  assert.match(staticHtml.headers.get("cache-control") ?? "", /public/);
  assert.ok(staticHtml.text.includes(customDrink));
  assert.ok(staticHtml.text.includes("Blue Bottle Test"));
  assert.match(staticHtml.text, /<svg[^>]*class="cup"/);

  const staticJson = await api(`/menu/${slug}.json`);
  assert.equal(staticJson.status, 200);
  assert.ok(staticJson.json.drinks.some((d) => d.name === customDrink));

  // Owner updates the menu again -> static menu updates automatically
  const secondDrink = `Cardamom Cortado ${Date.now()}`;
  const addSecond = await api("/api/menu", {
    method: "POST",
    token: shopOwnerToken,
    tenant: slug,
    body: { name: secondDrink, priceCents: 520, category: "Espresso" },
  });
  assert.equal(addSecond.status, 201);

  const staticHtml2 = await api(`/menu/${slug}.html`);
  assert.equal(staticHtml2.status, 200);
  assert.ok(staticHtml2.text.includes(secondDrink));

  const share = await api("/api/menu/share", { tenant: slug });
  assert.equal(share.status, 200);
  assert.equal(share.json.slug, slug);
  assert.ok(share.json.etag);
  assert.equal(share.json.path, `/menu/${slug}.html?v=${share.json.etag}`);

  const bustedHtml = await api(share.json.path);
  assert.equal(bustedHtml.status, 200);
  assert.ok(bustedHtml.text.includes(secondDrink));
});

test("cross-shop user profile, global+local stamps, and global+local promos", async () => {
  const ts = Date.now();
  const shopB = `shop-b-${ts}`;

  // Superadmin creates Shop B and a global promo
  const saLogin = await api("/admin/api/login", {
    method: "POST",
    body: { email: "superadmin@coffee.local", password: "superadmin-dev-password" },
  });
  assert.equal(saLogin.status, 200);
  const saToken = saLogin.json.token;

  const createB = await api("/admin/api/shops", {
    method: "POST",
    token: saToken,
    body: { slug: shopB, name: "Shop B Roasters", stampsRequired: 8 },
  });
  assert.equal(createB.status, 201);

  const globalPromo = await api("/admin/api/promos", {
    method: "POST",
    token: saToken,
    body: { title: `Global Spring ${ts}`, percentOff: 15, validDays: 7 },
  });
  assert.equal(globalPromo.status, 201);

  // Customer registers ONCE on default shop
  const email = `nomad-${ts}@coffee.local`;
  const reg = await api("/api/register", {
    method: "POST",
    tenant: "default",
    body: { name: "Nomad", email, password: "nomad-password-1" },
  });
  assert.equal(reg.status, 201, reg.text);

  const login = await api("/api/login", {
    method: "POST",
    tenant: "default",
    body: { email, password: "nomad-password-1" },
  });
  assert.equal(login.status, 200, login.text);
  const token = login.json.access_token;
  assert.ok(token.startsWith("gtok_"));

  // Order + approve at Shop A (default)
  const ownerA = await api("/admin/api/shops/default/impersonate", { method: "POST", token: saToken });
  const orderA = await api("/api/orders", {
    method: "POST",
    tenant: "default",
    token,
    body: { items: [{ drink: "Oat Flat White", qty: 1 }] },
  });
  assert.equal(orderA.status, 201, orderA.text);
  const appA = await api(`/api/orders/${orderA.json.order.id}/approve`, {
    method: "POST",
    tenant: "default",
    token: ownerA.json.token,
  });
  assert.equal(appA.status, 200, appA.text);

  // Same customer token works on Shop B!
  const meB = await api("/api/me", { tenant: shopB, token });
  assert.equal(meB.status, 200, meB.text);
  assert.equal(meB.json.email, email);

  // Order + approve at Shop B
  const ownerB = await api(`/admin/api/shops/${shopB}/impersonate`, { method: "POST", token: saToken });
  const orderB = await api("/api/orders", {
    method: "POST",
    tenant: shopB,
    token,
    body: { items: [{ drink: "Double Espresso", qty: 1 }] },
  });
  assert.equal(orderB.status, 201, orderB.text);
  const appB = await api(`/api/orders/${orderB.json.order.id}/approve`, {
    method: "POST",
    tenant: shopB,
    token: ownerB.json.token,
  });
  assert.equal(appB.status, 200, appB.text);

  // Shop B local promo (should NOT appear in Shop A)
  const localPromo = await api("/api/promos", {
    method: "POST",
    tenant: shopB,
    token: ownerB.json.token,
    body: { title: `Shop B Local ${ts}`, percentOff: 20, validDays: 7 },
  });
  assert.equal(localPromo.status, 201);
  const sendLocal = await api(`/api/promos/${localPromo.json.promo.id}/send`, {
    method: "POST",
    tenant: shopB,
    token: ownerB.json.token,
  });
  assert.equal(sendLocal.status, 200);

  // Allow waitUntil async event dispatch to settle
  await new Promise((r) => setTimeout(r, 300));

  // Verify synced stamps on Shop B card and cross-shop order history
  const cardB = await api("/api/me/card", { tenant: shopB, token });
  assert.equal(cardB.status, 200);
  assert.equal(cardB.json.card.stamps, 2);
  assert.equal(cardB.json.global.stamps, 2);

  const ordersB = await api("/api/me/orders", { tenant: shopB, token });
  assert.equal(ordersB.status, 200);
  assert.ok(ordersB.json.globalOrders.some((o) => o.shopSlug === "default"));
  assert.ok(ordersB.json.globalOrders.some((o) => o.shopSlug === shopB));

  // Verify global + local promo isolation
  const offersB = await api("/api/me/offers", { tenant: shopB, token });
  assert.ok(offersB.json.offers.some((p) => p.title === `Global Spring ${ts}`));
  assert.ok(offersB.json.offers.some((p) => p.title === `Shop B Local ${ts}`));

  const offersA = await api("/api/me/offers", { tenant: "default", token });
  assert.ok(offersA.json.offers.some((p) => p.title === `Global Spring ${ts}`));
  assert.ok(!offersA.json.offers.some((p) => p.title === `Shop B Local ${ts}`));

  // Superadmin network P&L overview aggregates across shops
  const overview = await api("/admin/api/overview?days=30", { token: saToken });
  assert.equal(overview.status, 200, overview.text);
  assert.ok(overview.json.totals.memberOrders >= 2);
  assert.ok(overview.json.totals.memberRevenueCents > 0);
});

test("shop locations, closest sorting, and discount filtering", async () => {
  const ts = Date.now();
  const slug = `loc-cafe-${ts}`;

  const saLogin = await api("/admin/api/login", {
    method: "POST",
    body: { email: "superadmin@coffee.local", password: "superadmin-dev-password" },
  });
  assert.equal(saLogin.status, 200);
  const saToken = saLogin.json.token;

  // 1. Seeded Budapest cafés sorted by closest to Danube Brew Bar (47.4812, 19.0518)
  const nearDanube = await api("/api/shops?lat=47.4812&lng=19.0518&sort=closest");
  assert.equal(nearDanube.status, 200, nearDanube.text);
  assert.ok(nearDanube.json.shops.length >= 4);
  assert.equal(nearDanube.json.shops[0].slug, "danube-brew");
  assert.equal(nearDanube.json.shops[0].kioskUrl, "/t/danube-brew/kiosk");
  assert.equal(nearDanube.json.shops[0].distanceKm, 0);
  assert.ok(nearDanube.json.discounts.some((d) => d.title.includes("Cold Brew")));

  // 2. Filtering by a specific discount finds only shops offering it
  const byDiscount = await api("/api/shops?discount=Matcha");
  assert.equal(byDiscount.status, 200);
  assert.ok(byDiscount.json.shops.some((s) => s.slug === "kazinczy-cup"));
  assert.ok(!byDiscount.json.shops.some((s) => s.slug === "danube-brew"));

  // 3. Superadmin creates a shop with custom coordinates + local promo, then updates location
  const created = await api("/admin/api/shops", {
    method: "POST",
    token: saToken,
    body: {
      slug,
      name: "Parliament Espresso",
      stampsRequired: 7,
      address: "Kossuth tér 5",
      neighborhood: "Lipótváros",
      city: "Budapest",
      lat: 47.5071,
      lng: 19.0457,
      tagline: "Square-side espresso bar",
    },
  });
  assert.equal(created.status, 201, created.text);

  const imp = await api(`/admin/api/shops/${slug}/impersonate`, { method: "POST", token: saToken });
  const localPromo = await api("/api/promos", {
    method: "POST",
    tenant: slug,
    token: imp.json.token,
    body: { title: `River Sunset ${ts}`, percentOff: 30, validDays: 7 },
  });
  assert.equal(localPromo.status, 201);
  const sent = await api(`/api/promos/${localPromo.json.promo.id}/send`, {
    method: "POST",
    tenant: slug,
    token: imp.json.token,
  });
  assert.equal(sent.status, 200);

  const foundByDeal = await api(`/api/shops?discount=${encodeURIComponent(`River Sunset ${ts}`)}&lat=47.5071&lng=19.0457`);
  assert.equal(foundByDeal.status, 200);
  assert.equal(foundByDeal.json.shops.length, 1);
  assert.equal(foundByDeal.json.shops[0].slug, slug);
  assert.equal(foundByDeal.json.shops[0].location.address, "Kossuth tér 5");
  assert.equal(foundByDeal.json.shops[0].distanceKm, 0);
  assert.equal(foundByDeal.json.shops[0].maxDiscountPercent, 30);

  const patched = await api(`/admin/api/shops/${slug}`, {
    method: "PATCH",
    token: saToken,
    body: { address: "Vértanúk tere 1", lat: 47.505, lng: 19.048 },
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.json.shop.config.address, "Vértanúk tere 1");
});
