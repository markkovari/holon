// Three separated 1920x1080 @ 60fps promo videos for the Cloudflare Workers coffee-stamp app:
//   1. Customer POV (out/customer/frames.txt -> out/cf-coffee-customer.mp4)
//   2. Owner POV    (out/owner/frames.txt    -> out/cf-coffee-owner.mp4)
//   3. Admin POV    (out/admin/frames.txt    -> out/cf-coffee-admin.mp4)
//
// Run against a FRESH local wrangler dev (rm -rf examples/cf-coffee-stamp/.wrangler/state first):
//   node tools/screencast/cf-coffee-promos.mjs && bash tools/screencast/cf-coffee-promos.sh

import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.COFFEE_URL ?? "http://127.0.0.1:8787";
const OUT = new URL("./out/", import.meta.url).pathname;
const K = 2; // capture at 1/K speed; ffmpeg restores 1x at 60fps
const W = 1920;
const H = 1080;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * K));

async function api(urlPath, { method = "GET", body, token, tenant } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers["authorization"] = `Bearer ${token}`;
  if (tenant) headers["x-tenant"] = tenant;
  const res = await fetch(`${BASE}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON
  }
  return { status: res.status, text, json };
}

async function buyAndApprove({ tenant, custToken, ownerToken, drink = "Oat Flat White", promoId, freeCoffee = false }) {
  const body = { items: [{ drink, qty: 1 }] };
  if (promoId) body.promoId = promoId;
  if (freeCoffee) body.freeCoffee = true;
  const o = await api("/api/orders", { method: "POST", tenant, token: custToken, body });
  if (o.status === 201 && o.json?.order?.id) {
    await api(`/api/orders/${o.json.order.id}/approve`, { method: "POST", tenant, token: ownerToken });
  }
  return o;
}

async function seedEnvironment() {
  const sa = await api("/admin/api/login", {
    method: "POST",
    body: { email: "superadmin@coffee.local", password: "superadmin-dev-password" },
  });
  if (sa.status !== 200) throw new Error(`Superadmin login failed: ${sa.text}`);
  const saToken = sa.json.token;

  // Create Shop B (only 2 clean shops in the whole network)
  await api("/admin/api/shops", {
    method: "POST",
    token: saToken,
    body: { slug: "blue-bottle", name: "Blue Bottle Roasters", stampsRequired: 8 },
  });

  // 1 clean global promo
  await api("/admin/api/promos", {
    method: "POST",
    token: saToken,
    body: { title: "All Cafés · Spring", percentOff: 15, validDays: 14 },
  });

  // Owner Elena on Shop A
  await api("/api/staff/bootstrap", {
    method: "POST",
    tenant: "default",
    body: { name: "Elena", email: "owner@coffee.local", password: "owner-password-1" },
  });
  const ownerLogin = await api("/api/login", {
    method: "POST",
    tenant: "default",
    body: { email: "owner@coffee.local", password: "owner-password-1" },
  });
  const impA = await api("/admin/api/shops/default/impersonate", { method: "POST", token: saToken });
  const ownerAToken = ownerLogin.status === 200 ? ownerLogin.json.access_token : impA.json.token;
  const impB = await api("/admin/api/shops/blue-bottle/impersonate", { method: "POST", token: saToken });
  const ownerBToken = impB.json.token;

  // Seed 14 days of realistic demo orders on Shop A & Shop B
  await api("/api/owner/demo-data", { method: "POST", token: ownerAToken, tenant: "default", body: { days: 14 } });
  await api("/api/owner/demo-data", { method: "POST", token: ownerBToken, tenant: "blue-bottle", body: { days: 14 } });

  // 1 clean shop-local promo on Shop A
  const lp = await api("/api/promos", {
    method: "POST",
    token: ownerAToken,
    tenant: "default",
    body: { title: "Morning Regulars", percentOff: 20, validDays: 14 },
  });
  const localPromoId = lp.json?.promo?.id;
  if (localPromoId) {
    await api(`/api/promos/${localPromoId}/send`, { method: "POST", token: ownerAToken, tenant: "default" });
  }

  // Seed real free coffees & promo discounts from background regulars so Owner P&L has authentic non-zero costs
  for (const regName of ["Liam", "Sofia", "Noah"]) {
    const em = `${regName.toLowerCase()}@coffee.local`;
    await api("/api/register", { method: "POST", tenant: "default", body: { name: regName, email: em, password: "reg-password-1" } });
    const lg = await api("/api/login", { method: "POST", tenant: "default", body: { email: em, password: "reg-password-1" } });
    const tok = lg.json.access_token;
    // 1 promo-discounted order + 7 regular orders -> unlocks 1 free coffee -> redeems it
    if (localPromoId) {
      await buyAndApprove({ tenant: "default", custToken: tok, ownerToken: ownerAToken, drink: "Iced Caramel Latte", promoId: localPromoId });
    }
    for (let i = 0; i < 7; i++) {
      await buyAndApprove({ tenant: "default", custToken: tok, ownerToken: ownerAToken, drink: i % 2 === 0 ? "Oat Flat White" : "Pour-Over Single Origin" });
    }
    await buyAndApprove({ tenant: "default", custToken: tok, ownerToken: ownerAToken, drink: "Ceremonial Matcha", freeCoffee: true });
    // Also a couple orders on Shop B so Admin Network P&L has both shops populated
    await buyAndApprove({ tenant: "blue-bottle", custToken: tok, ownerToken: ownerBToken, drink: "Oat Flat White" });
  }

  // Register Maya (hero customer) with 6 prior stamps split across Shop A & Shop B
  const email = "maya@coffee.local";
  const password = "maya-password-1";
  await api("/api/register", { method: "POST", tenant: "default", body: { name: "Maya", email, password } });
  const mayaLogin = await api("/api/login", { method: "POST", tenant: "default", body: { email, password } });
  const mayaToken = mayaLogin.json.access_token;

  for (let i = 0; i < 4; i++) {
    await buyAndApprove({ tenant: "default", custToken: mayaToken, ownerToken: ownerAToken, drink: "Oat Flat White" });
  }
  for (let i = 0; i < 2; i++) {
    await buyAndApprove({ tenant: "blue-bottle", custToken: mayaToken, ownerToken: ownerBToken, drink: "Double Espresso" });
  }
  // Wait briefly for waitUntil UserShardDO events to settle
  await new Promise((r) => setTimeout(r, 400));

  return { saToken, ownerAToken, ownerBToken, email, password };
}

const OVERLAY_JS = `
(() => {
  if (window.__promoCard) return;
  const mount = () => {
    if (document.getElementById('__promo_root')) return;
    if (!document.body) { setTimeout(mount, 10); return; }
    const style = document.createElement('style');
    style.textContent = \`
      #__promo_cur { position:fixed; left:0; top:0; width:36px; height:36px; pointer-events:none; z-index:99999; filter:drop-shadow(0 3px 6px rgba(0,0,0,.4)); transform:translate(200px,200px); }
      .__promo_rip { position:fixed; width:20px; height:20px; margin:-10px 0 0 -10px; border:3px solid #f59e0b; border-radius:50%; pointer-events:none; z-index:99998; opacity:0; }
      #__promo_pill { position:fixed; left:50%; top:18px; transform:translateX(-50%); z-index:99997; font:800 18px system-ui; letter-spacing:2px; padding:7px 20px; border-radius:999px; border:2px solid rgba(255,255,255,.9); box-shadow:0 6px 20px rgba(0,0,0,.22); opacity:0; transition:opacity .25s; pointer-events:none; }
      #__promo_sub { position:fixed; left:50%; bottom:22px; transform:translateX(-50%); max-width:1420px; text-align:center; font:800 30px/1.25 "Inter",system-ui,sans-serif; color:#fff; background:rgba(17,14,12,.88); backdrop-filter:blur(8px); padding:11px 28px 13px; border-radius:14px; border:1.5px solid rgba(255,255,255,.22); box-shadow:0 10px 30px rgba(0,0,0,.35); opacity:0; transition:opacity .22s; z-index:99997; pointer-events:none; }
      #__promo_sub b { color:#ffd60a; }
      [data-sonner-toaster] { bottom: 96px !important; }
      #__promo_card { position:fixed; inset:0; background:radial-gradient(circle at 50% 40%,#3a1d0c,#0b0705); color:#fff; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:20px; opacity:0; transition:opacity .45s; z-index:999999; text-align:center; font-family:system-ui; pointer-events:none; padding: 0 80px; }
      #__promo_card h1 { font:900 92px/1.08 system-ui; margin:0; letter-spacing:-2px; }
      #__promo_card h1 b { color:#ffd60a; }
      #__promo_card p { font:600 36px/1.35 system-ui; margin:0; color:#f5e6d3; max-width:1280px; }
      #__promo_card .tag { font:900 22px system-ui; padding:8px 24px; border-radius:999px; color:#000; letter-spacing:2px; }
    \`;
    document.head.appendChild(style);
    const root = document.createElement('div');
    root.id = '__promo_root';
    root.innerHTML = \`
      <svg id="__promo_cur" viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.9L21 10.5z" fill="#fff" stroke="#000" stroke-width="1.6" stroke-linejoin="round"/></svg>
      <div id="__promo_pill"></div>
      <div id="__promo_sub"></div>
      <div id="__promo_card"></div>
    \`;
    document.body.appendChild(root);
  };
  mount();

  let cx = 200, cy = 200;
  const K = ${K};
  const smooth = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  window.__promoCurTo = (x, y, ms = 420) => new Promise((res) => {
    const sx = cx, sy = cy, dx = x - sx, dy = y - sy;
    const t0 = performance.now();
    const dur = ms * K;
    function step(now) {
      const k = Math.min(1, (now - t0) / dur);
      const u = smooth(k);
      cx = sx + dx * u; cy = sy + dy * u;
      const el = document.getElementById('__promo_cur');
      if (el) el.style.transform = \`translate(\${cx}px,\${cy}px)\`;
      if (k < 1) requestAnimationFrame(step); else res();
    }
    requestAnimationFrame(step);
  });
  window.__promoClick = () => {
    const r = document.createElement('div');
    r.className = '__promo_rip';
    r.style.left = cx + 'px'; r.style.top = cy + 'px';
    document.getElementById('__promo_root')?.appendChild(r);
    r.animate([{ opacity: 0.95, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(4)' }], { duration: 460 * K, easing: 'ease-out' }).onfinish = () => r.remove();
  };
  window.__promoSub = (html) => {
    const el = document.getElementById('__promo_sub');
    if (!el) return;
    if (!html) { el.style.opacity = '0'; return; }
    el.innerHTML = html; el.style.opacity = '1';
  };
  window.__promoPill = (label, bg, fg = '#000') => {
    const el = document.getElementById('__promo_pill');
    if (!el) return;
    if (!label) { el.style.opacity = '0'; return; }
    el.textContent = label; el.style.background = bg; el.style.color = fg; el.style.opacity = '1';
  };
  window.__promoCard = (html) => {
    const el = document.getElementById('__promo_card');
    if (!el) return;
    el.innerHTML = html || ''; el.style.opacity = html ? '1' : '0';
  };
})();
`;

async function startRecorder(page, name) {
  const dir = path.join(OUT, name);
  const framesDir = path.join(dir, "frames");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(framesDir, { recursive: true });

  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  let idx = 0;

  cdp.on("Page.screencastFrame", async (ev) => {
    const file = `f${String(idx++).padStart(5, "0")}.jpg`;
    fs.writeFileSync(path.join(framesDir, file), Buffer.from(ev.data, "base64"));
    frames.push({ file, ts: ev.metadata.timestamp });
    await cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId }).catch(() => {});
  });

  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, everyNthFrame: 1 });

  return async function stop() {
    await cdp.send("Page.stopScreencast").catch(() => {});
    const lines = ["ffconcat version 1.0"];
    for (let i = 0; i < frames.length; i++) {
      lines.push(`file 'frames/${frames[i].file}'`);
      if (i + 1 < frames.length) {
        const dt = Math.max(1 / 120, frames[i + 1].ts - frames[i].ts);
        lines.push(`duration ${dt.toFixed(6)}`);
      }
    }
    if (frames.length > 0) {
      lines.push(`file 'frames/${frames[frames.length - 1].file}'`);
      lines.push("duration 0.1");
    }
    fs.writeFileSync(path.join(dir, "frames.txt"), lines.join("\n") + "\n");
    console.log(`Captured ${frames.length} frames for ${name} -> ${dir}`);
  };
}

async function moveClick(page, locator, ms = 380) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  const box = await locator.boundingBox();
  if (box) {
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.evaluate(({ x, y, ms }) => window.__promoCurTo(x, y, ms), { x, y, ms });
    await page.evaluate(() => window.__promoClick());
    await sleep(140);
  }
  await locator.click();
}

async function signInKiosk(page, email, password) {
  const root = page.locator("#root");
  const signInBtn = root.locator("#signInBtn").or(root.getByRole("button", { name: /^Sign in$/i })).first();
  await moveClick(page, signInBtn);
  await sleep(450);
  await page.getByPlaceholder("Email").fill(email);
  await page.getByPlaceholder("Password").fill(password);
  await moveClick(page, page.getByRole("button", { name: /^Sign in$/i }).last());
  await page.waitForSelector("#signedIn");
  await sleep(900);
}

async function recordCustomerPov(browser, { email, password, ownerAToken, ownerBToken }) {
  const context = await browser.newContext({ viewport: { width: W, height: H } });
  await context.addInitScript(OVERLAY_JS);
  const page = await context.newPage();

  await page.goto(`${BASE}/menu/default.html`, { waitUntil: "networkidle" });
  const stop = await startRecorder(page, "customer");

  // 1. Hook
  await page.evaluate(() => {
    window.__promoCard(
      `<span class="tag" style="background:#0ea5e9">CUSTOMER POV</span><h1>Tired of stamps locked to <b>one café?</b></h1><p>And never knowing where your discounts or free coffees are waiting?</p>`,
    );
  });
  await sleep(2400);
  await page.evaluate(() => {
    window.__promoCard(
      `<span class="tag" style="background:#0ea5e9">MEET MAYA</span><h1>One Coffee Passport. <b>Every café.</b></h1><p>Maya has <b>6/8 stamps</b> across two cafés. Two more coffees — and the next one is <b>FREE</b>.</p>`,
    );
  });
  await sleep(2500);

  // 2. Shareable menu -> Kiosk
  await page.evaluate(() => {
    window.__promoCard("");
    window.__promoPill("MAYA · CUSTOMER", "#0ea5e9", "#000");
    window.__promoSub("Open any café's <b>live menu link</b> and jump straight into ordering");
  });
  await sleep(1300);
  await moveClick(page, page.locator("a.cta"));
  await page.waitForLoadState("networkidle");
  await sleep(700);

  // 3. Sign in at Shop A -> see clean Coffee Passport (6/8 stamps + visits across both cafés!)
  await page.evaluate(() => {
    window.__promoPill("MAYA · ROAST & RITUAL (SHOP A)", "#0ea5e9", "#000");
    window.__promoSub("One login shows Maya's <b>Coffee Passport</b>: 6/8 stamps &amp; visits across both cafés");
  });
  await signInKiosk(page, email, password);
  await sleep(1600);

  // 4. Order at Shop A -> Stamp #7
  await page.evaluate(() => window.__promoSub("Morning flat white at <b>Roast &amp; Ritual</b> → <b>Stamp #7</b>"));
  const root = page.locator("#root");
  await moveClick(page, root.getByRole("button", { name: /Oat Flat White/i }).first());
  await sleep(600);
  await moveClick(page, root.locator("#orderBtn"));
  await sleep(900);

  // Barista approves Maya's unapproved order in background so Stamp #7 lands
  const ordersA = await api("/api/orders", { tenant: "default", token: ownerAToken });
  const latestA = (ordersA.json?.orders ?? []).find(
    (o) => !o.purchaseApprovedAt && String(o.customerName || "").toLowerCase().includes("maya"),
  );
  if (latestA) {
    await api(`/api/orders/${latestA.id}/approve`, { method: "POST", tenant: "default", token: ownerAToken });
  }
  await sleep(1100);

  // 5. Walk into Shop B (Blue Bottle Roasters) -> same login -> sees 7/8 stamps + Shop A visit!
  await page.goto(`${BASE}/t/blue-bottle`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    window.__promoPill("MAYA · BLUE BOTTLE (SHOP B)", "#0ea5e9", "#000");
    window.__promoSub("Afternoon at <b>Blue Bottle Roasters</b> — her <b>7/8 stamps</b> &amp; morning visit are already here");
  });
  await signInKiosk(page, email, password);
  await sleep(1600);

  // 6. Order at Shop B -> Stamp #8 -> Free coffee unlocked!
  await page.evaluate(() => window.__promoSub("Afternoon espresso at <b>Blue Bottle</b> → <b>Stamp #8 · Free coffee unlocked!</b>"));
  await moveClick(page, root.getByRole("button", { name: /Double Espresso/i }).first());
  await sleep(550);
  await moveClick(page, root.locator("#orderBtn"));
  await sleep(900);

  const ordersB = await api("/api/orders", { tenant: "blue-bottle", token: ownerBToken });
  const latestB = (ordersB.json?.orders ?? []).find(
    (o) => !o.purchaseApprovedAt && String(o.customerName || "").toLowerCase().includes("maya"),
  );
  if (latestB) {
    await api(`/api/orders/${latestB.id}/approve`, { method: "POST", tenant: "blue-bottle", token: ownerBToken });
  }
  await sleep(1400);

  // Close the confirmation modal (keeps Maya signed in and refreshes her card -> shows Free coffee ready!)
  const closeBtn = page.getByRole("button", { name: /done|new order|close|order another/i }).first();
  if (await closeBtn.isVisible().catch(() => false)) {
    await moveClick(page, closeBtn);
  } else {
    await page.keyboard.press("Escape");
  }
  await sleep(1200);

  // 7. Claim the FREE coffee (€0.00) while still signed in as Maya!
  await page.evaluate(() => window.__promoSub("<b>🎁 Free coffee ready!</b> Maya picks an Oat Flat White and taps <b>Use my free coffee</b>"));
  await moveClick(page, root.getByRole("button", { name: /Oat Flat White/i }).first());
  await sleep(700);
  const freeBtn = root.locator("#freeCoffee");
  if (await freeBtn.isVisible().catch(() => false)) {
    await moveClick(page, freeBtn);
    await sleep(1000);
  }
  await page.evaluate(() => window.__promoSub("Earned across two cafés — redeemed right away for <b>€0.00</b>"));
  await moveClick(page, root.locator("#orderBtn"));
  await sleep(2000);

  // End card
  await page.evaluate(() => {
    window.__promoSub("");
    window.__promoPill("");
    window.__promoCard(
      `<span class="tag" style="background:#0ea5e9">CUSTOMER POV</span><h1>One passport. <b>Every café.</b></h1><p>See your stamps, visits &amp; discounts clearly — collect anywhere, redeem everywhere.</p>`,
    );
  });
  await sleep(2200);

  await stop();
  await context.close();
}

async function recordOwnerPov(browser, { ownerAToken }) {
  const context = await browser.newContext({ viewport: { width: W, height: H } });
  await context.addInitScript(OVERLAY_JS);
  const page = await context.newPage();

  await page.goto(`${BASE}/owner`, { waitUntil: "networkidle" });
  const stop = await startRecorder(page, "owner");

  // 1. Hook
  await page.evaluate(() => {
    window.__promoCard(
      `<span class="tag" style="background:#8b5cf6;color:#fff">OWNER POV</span><h1>Does loyalty actually <b>make you money?</b></h1><p>See exact revenue won from signed-in regulars vs. what free coffees &amp; promos really cost.</p>`,
    );
  });
  await sleep(2600);
  await page.evaluate(() => {
    window.__promoCard("");
    window.__promoPill("ELENA · SHOP OWNER", "#8b5cf6", "#fff");
    window.__promoSub("Elena signs in to her shop's <b>Owner Dashboard</b>");
  });
  await sleep(800);

  const gate = page.locator("#gate");
  if (await gate.isVisible().catch(() => false)) {
    await gate.locator("#email").fill("owner@coffee.local");
    await gate.locator("#password").fill("owner-password-1");
    await moveClick(page, gate.getByRole("button", { name: /sign in/i }).first());
    await sleep(900);
    if (await gate.isVisible().catch(() => false)) {
      await page.evaluate((tok) => localStorage.setItem("coffee_staff_token", tok), ownerAToken);
      await page.reload({ waitUntil: "networkidle" });
      await sleep(700);
    }
  }

  const appRoot = page.locator("#root");

  // 2. Trends: Loyalty P&L (Won vs. Given Away) & Members vs. Guests
  const trendsTab = appRoot.getByRole("tab", { name: /trends/i }).or(appRoot.getByRole("button", { name: /trends/i })).first();
  await moveClick(page, trendsTab);
  await page.waitForSelector("#loyaltyRoi");
  await sleep(900);

  await page.evaluate(() =>
    window.__promoSub("<b>Loyalty P&amp;L:</b> real revenue <b>won from members</b> vs. free coffees &amp; promo discounts given away"),
  );
  await sleep(3000);

  await page.evaluate(() =>
    window.__promoSub("<b>Logged-in Members vs. Walk-in Guests</b> — repeat visits, ticket size &amp; member share"),
  );
  await sleep(2400);

  // 3. Filter by Members to isolate logged-in traffic
  await page.evaluate(() => window.__promoSub("Filter by <b>Members</b> to see hourly demand driven by signed-in regulars"));
  const membersBtn = appRoot.getByRole("button", { name: /^Members$/i }).first();
  if (await membersBtn.isVisible().catch(() => false)) {
    await moveClick(page, membersBtn);
    await sleep(1600);
  }
  await page.evaluate(() => window.scrollTo({ top: 440, behavior: "smooth" }));
  await sleep(1800);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await sleep(600);

  // 4. Menu tab -> add coffee -> live shareable menu
  await page.evaluate(() => window.__promoSub("Add a seasonal coffee — your <b>shareable static menu</b> updates automatically"));
  const menuTab = appRoot.getByRole("tab", { name: /menu/i }).or(appRoot.getByRole("button", { name: /menu/i })).first();
  await moveClick(page, menuTab);
  await sleep(800);

  await page.locator("#menuName").fill("Cardamom Cortado");
  await page.locator("#menuDesc").fill("Double espresso, steamed milk, freshly crushed cardamom");
  await page.locator("#menuPrice").fill("5.20");
  await page.locator("#menuCategory").fill("Espresso");
  await moveClick(page, page.locator("#menuSave"));
  await sleep(1100);

  const viewLink = appRoot.getByRole("link", { name: /view/i }).first();
  const href = await viewLink.getAttribute("href");
  await moveClick(page, appRoot.getByRole("button", { name: /share menu/i }).first());
  await sleep(700);
  if (href) {
    await page.goto(`${BASE}${href}`, { waitUntil: "networkidle" });
    await page.evaluate(() => {
      window.__promoPill("ELENA · LIVE SHAREABLE MENU", "#8b5cf6", "#fff");
      window.__promoSub("One live, cache-busted link — brings new regulars straight into your kiosk");
    });
    await sleep(2000);
  }

  // End card
  await page.evaluate(() => {
    window.__promoSub("");
    window.__promoPill("");
    window.__promoCard(
      `<span class="tag" style="background:#8b5cf6;color:#fff">OWNER POV</span><h1>Measurable ROI. <b>Zero guesswork.</b></h1><p>Track what stamps earn you vs. what giveaways cost — with your own isolated shop DB.</p>`,
    );
  });
  await sleep(2200);

  await stop();
  await context.close();
}

async function recordAdminPov(browser) {
  const context = await browser.newContext({ viewport: { width: W, height: H } });
  await context.addInitScript(OVERLAY_JS);
  const page = await context.newPage();

  await page.goto(`${BASE}/admin`, { waitUntil: "networkidle" });
  const stop = await startRecorder(page, "admin");

  await page.evaluate(() => {
    window.__promoCard(
      `<span class="tag" style="background:#f59e0b;color:#000">NETWORK ADMIN</span><h1>Every café's <b>Loyalty ROI</b> in one view</h1><p>Total revenue won from stamps vs. total free coffees &amp; discounts across the network</p>`,
    );
  });
  await sleep(2200);
  await page.evaluate(() => {
    window.__promoCard("");
    window.__promoPill("NETWORK ADMIN", "#f59e0b", "#000");
    window.__promoSub("Inspect <b>network-wide Loyalty P&amp;L</b> across every isolated café");
  });
  await page.locator("#password").fill("superadmin-dev-password");
  await moveClick(page, page.locator("#loginForm button[type='submit']"));
  await page.waitForSelector("#networkRoi .kpi");
  await sleep(2800);

  await page.evaluate(() =>
    window.__promoSub("Every shop keeps its own SQLite DB — with transparent win vs. giveaway ROI"),
  );
  await sleep(2400);

  await page.evaluate(() => {
    window.__promoSub("");
    window.__promoPill("");
    window.__promoCard(
      `<span class="tag" style="background:#f59e0b;color:#000">NETWORK ADMIN</span><h1>Isolated cafés. <b>Measurable network.</b></h1><p>Per-shop SQLite Durable Objects · Sharded customer passports</p>`,
    );
  });
  await sleep(2000);

  await stop();
  await context.close();
}

async function main() {
  const creds = await seedEnvironment();
  const browser = await chromium.launch({ headless: true });
  try {
    await recordCustomerPov(browser, creds);
    await recordOwnerPov(browser, creds);
    await recordAdminPov(browser);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
