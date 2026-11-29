// Promo cut: Roast & Ritual Coffee, ~60 s, 1920x1080.
// Two real 1920x1080 browsers (customer, barista) sit side by side in one stage; a scripted camera
// shows only the one where the action is, with eased zooms, a visible cursor and big subtitles.
// Frames come from CDP screencast (JPEG q92), not recordVideo, so text stays sharp.
//
//   cargo xtask host coffee-stamp &   # :3092, fresh state
//   node coffee-promo.mjs && bash coffee-promo.sh      # -> out/coffee-promo.mp4
import { chromium } from "playwright";
import fs from "node:fs";

const PORT = process.env.COFFEE_PORT || "3092";
const CUSTOMER = `http://127.0.0.1:${PORT}`; // distinct origins: separate localStorage per "device"
const BARISTA = `http://localhost:${PORT}`;
const OUT = new URL("./out/", import.meta.url).pathname;
const FRAMES = OUT + "frames/";
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(FRAMES, { recursive: true });

const K = 2; // record at 1/K speed; see below
const W = 1920, H = 1080, GAP = 160;
const OFF = [0, W + GAP]; // world x of each pane
// Recorded at 1/K speed so Chrome's ~30-55 fps screencast is >=60 frames per *video* second; coffee-promo.sh
// speeds it back up K x by picking frames, with no interpolation. Every duration below is video time.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * K));

const STAGE = `<!doctype html><meta charset=utf-8><style>
:root{--bg:#0b0705}
html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:var(--bg);font-family:-apple-system,"Inter",system-ui,sans-serif}
#world{position:absolute;left:0;top:0;width:${2 * W + GAP}px;height:${H}px;transform-origin:0 0;will-change:transform}
.pane{position:absolute;top:0;width:${W}px;height:${H}px;border:0;background:#fff}
.tag{position:absolute;top:-70px;font:800 40px system-ui;color:#fff;background:#d97706;padding:8px 22px;border-radius:14px}
#cur{position:absolute;left:0;top:0;width:44px;height:44px;pointer-events:none;z-index:9;filter:drop-shadow(0 3px 5px #000a)}
.rip{position:absolute;width:20px;height:20px;margin:-10px 0 0 -10px;border:4px solid #fbbf24;border-radius:50%;pointer-events:none;z-index:8;opacity:0}
#sub{position:fixed;left:50%;bottom:44px;transform:translateX(-50%);max-width:1700px;text-align:center;
 font:900 60px/1.15 "Inter",system-ui,sans-serif;color:#fff;background:#000;padding:14px 34px 18px;border-radius:20px;
 border:4px solid #fff;box-shadow:0 10px 40px #000c;opacity:0;transition:opacity .25s;z-index:20;letter-spacing:-.5px}
#sub b{color:#ffd60a}
#card{position:fixed;inset:0;background:radial-gradient(circle at 50% 40%,#3a1d0c,#0b0705);color:#fff;display:flex;flex-direction:column;
 align-items:center;justify-content:center;gap:26px;opacity:0;transition:opacity .5s;z-index:30;text-align:center;font-family:system-ui}
#card h1{font:900 130px/1.05 system-ui;margin:0;letter-spacing:-3px} #card h1 b{color:#ffd60a}
#card p{font:700 52px system-ui;margin:0;color:#f5e6d3}
</style>
<div id=world>
 <div class=tag style="left:0">📱 Customer</div><div class=tag style="left:${OFF[1]}px">🧑‍🍳 Barista</div>
 <iframe id=p0 class=pane style="left:0" src="${CUSTOMER}/"></iframe>
 <iframe id=p1 class=pane style="left:${OFF[1]}px" src="${BARISTA}/"></iframe>
 <svg id=cur viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.9L21 10.5z" fill="#fff" stroke="#000" stroke-width="1.6" stroke-linejoin="round"/></svg>
</div>
<div id=sub></div>
<div id=card></div>
<script>
const bez=(x1,y1,x2,y2)=>{const f=(t,a,b)=>3*a*t*(1-t)*(1-t)+3*b*t*t*(1-t)+t*t*t;
 return x=>{if(x<=0)return 0;if(x>=1)return 1;let lo=0,hi=1,t=x;for(let i=0;i<30;i++){const v=f(t,x1,x2);if(Math.abs(v-x)<1e-5)break;v<x?lo=t:hi=t;t=(lo+hi)/2}return f(t,y1,y2)}};
const EASE={inout:bez(.65,0,.35,1),smooth:bez(.45,0,.2,1),whoosh:bez(.7,0,.2,1),out:bez(.16,1,.3,1)};
const world=document.getElementById('world'),cur=document.getElementById('cur');
const cam={x:${W / 2},y:${H / 2},s:1},pt={x:200,y:200};
function applyCam(){world.style.transform='translate('+(${W / 2}-cam.x*cam.s)+'px,'+(${H / 2}-cam.y*cam.s)+'px) scale('+cam.s+')'}
function applyCur(){cur.style.transform='translate('+pt.x+'px,'+pt.y+'px) scale('+Math.max(.8,1/Math.sqrt(cam.s))+')'}
const K=${K};
const run=(ms0,step)=>new Promise(res=>{const ms=ms0*K;const t0=performance.now();(function f(n){const k=Math.min(1,(n-t0)/ms);step(k);k<1?requestAnimationFrame(f):res()})(t0)});
window.camTo=(x,y,s,ms,e='inout')=>{const a={...cam},E=EASE[e];return run(ms,k=>{const u=E(k);
 cam.x=a.x+(x-a.x)*u;cam.y=a.y+(y-a.y)*u;
 // zoom interpolates in log space so in/out feels even
 cam.s=Math.exp(Math.log(a.s)+(Math.log(s)-Math.log(a.s))*u);applyCam();applyCur()})};
window.curTo=(x,y,ms)=>{const a={...pt},dx=x-a.x,dy=y-a.y,d=Math.hypot(dx,dy)||1,bow=Math.min(120,d*.18),
 cx=a.x+dx/2-dy/d*bow,cy=a.y+dy/2+dx/d*bow,E=EASE.smooth;
 return run(ms,k=>{const u=E(k),v=1-u;pt.x=v*v*a.x+2*v*u*cx+u*u*x;pt.y=v*v*a.y+2*v*u*cy+u*u*y;applyCur()})};
window.curSet=(x,y)=>{pt.x=x;pt.y=y;applyCur()};
window.ripple=()=>{const r=document.createElement('div');r.className='rip';r.style.left=pt.x+'px';r.style.top=pt.y+'px';world.appendChild(r);
 cur.animate([{transform:cur.style.transform},{transform:cur.style.transform+' scale(.82)'},{transform:cur.style.transform}],{duration:220*K});
 r.animate([{opacity:.95,transform:'scale(1)'},{opacity:0,transform:'scale(4.5)'}],{duration:520*K,easing:'ease-out'}).onfinish=()=>r.remove()};
window.sub=(h)=>{const s=document.getElementById('sub');if(!h){s.style.opacity=0;return}s.innerHTML=h;s.style.opacity=1};
window.card=(h)=>{const c=document.getElementById('card');c.innerHTML=h||'';c.style.opacity=h?1:0};
applyCam();applyCur();
</script>`;

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME || undefined, args: ["--disable-frame-rate-limit", "--disable-gpu-vsync"] });
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
await page.setContent(STAGE); // both iframes are cross-origin to the stage and to each other
const F = [page.frameLocator("#p0"), page.frameLocator("#p1")];
await page.locator("#p0").waitFor();
await sleep(2500);

// --- helpers -------------------------------------------------------------------------------
const rectOf = async (loc) =>
  loc.evaluate((el) => { let r = el.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) { el.scrollIntoView({ block: "center", behavior: "instant" }); r = el.getBoundingClientRect(); } return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const world = (p, r) => ({ x: OFF[p] + r.x, y: r.y, w: r.w, h: r.h });
// Frame a world rect with margin; zoom is clamped so text is big but nothing is cut.
const cam = async (p, r, ms = 1100, { s: forced, e = "inout", bias = 0, lift = true } = {}) => {
  const w = world(p, r);
  const fit = Math.min((W * 0.9) / w.w, (H * 0.58) / w.h);
  const s = Math.max(1, Math.min(2.4, forced ? Math.min(forced, (W * 0.9) / w.w) : fit));
  // look a little below the target so it sits above the subtitle bar
  await page.evaluate(([x, y, s, ms, e]) => camTo(x, y, s, ms, e), [w.x + w.w / 2, w.y + w.h / 2 + bias + (lift ? 170 / s : 0), s, ms, e]);
};
const camSel = async (p, sel, ms, o) => {
  const ups = sel.match(/^\^*/)[0].length; // each leading ^ frames one level up
  let l = F[p].locator(sel.slice(ups)).first();
  for (let i = 0; i < ups; i++) l = l.locator("xpath=..");
  return cam(p, await rectOf(l), ms, o);
};
const sub = (h) => page.evaluate((h) => sub(h), h);
const card = (h) => page.evaluate((h) => card(h), h);

const target = async (p, loc) => { const r = world(p, await rectOf(loc)); return { x: r.x + r.w * 0.5, y: r.y + r.h * 0.5 }; };
const goTo = async (p, loc, ms = 750) => { const t = await target(p, loc); await page.evaluate(([x, y, ms]) => curTo(x, y, ms), [t.x, t.y, ms]); };
const click = async (p, loc, ms = 750) => {
  await goTo(p, loc, ms);
  await page.evaluate(() => ripple());
  await sleep(140);
  await loc.evaluate((el) => el.click());
  await sleep(260);
};
const type = async (p, loc, text, delay = 85) => {
  await goTo(p, loc, 600);
  await page.evaluate(() => ripple());
  await loc.focus();
  await page.keyboard.type(text, { delay: delay * K });
  await sleep(250);
};
const pick = async (p, loc, value) => { await goTo(p, loc, 600); await page.evaluate(() => ripple()); await loc.selectOption(value); await sleep(350); };
const api = async (base, path, body) => {
  const r = await fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
  return r.json().catch(() => ({}));
};

// --- capture -------------------------------------------------------------------------------
const cdp = await ctx.newCDPSession(page);
const frames = [], writes = [];
let n = 0;
cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
  const f = `${FRAMES}${String(n++).padStart(6, "0")}.jpg`;
  cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  frames.push({ f, t: metadata.timestamp });
  writes.push(fs.promises.writeFile(f, Buffer.from(data, "base64")));
});
const T0 = Date.now();
const mark = (l) => console.log(String(((Date.now() - T0) / 1000).toFixed(1)).padStart(5), l);

// start state, off camera: barista already sitting on the queue; customer on the login panel.
await F[1].locator("#tabQueue").evaluate((el) => el.click());
await page.evaluate(() => { camTo(960, 540, 1, 1, "inout"); curSet(1100, 700); card(`<h1>Your <b>regulars</b><br>forgot their stamp card.</h1>`); });
await sleep(400);
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 78, maxWidth: W, maxHeight: H, everyNthFrame: 1 });

try {
  // 0 — hook ----------------------------------------------------------------------------
  mark("hook");
  await sleep(2300);
  await card("");
  await camSel(0, "#loginPanel", 1000, { e: "out" });
  await sub(`Paper stamp cards? <b>Lost.</b> Forgotten. Never again.`);
  await sleep(1300);

  // 1 — customer opens a card -------------------------------------------------------------
  mark("open card");
  await sub(`Maya opens her <b>digital stamp card</b> — no app to install`);
  await type(0, F[0].locator("#custName"), "Maya", 90);
  await type(0, F[0].locator("#custEmail"), "maya@coffee.test", 45);
  await click(0, F[0].getByRole("button", { name: "Open Card" }));
  await F[0].locator("#punchGrid .slot").first().waitFor();
  await camSel(0, "#punchGrid", 1100);
  await sleep(1200);

  // 2 — she orders ahead -------------------------------------------------------------------
  mark("order");
  await sub(`She orders ahead — straight from the card <b>☕</b>`);
  await camSel(0, "^#custDrink", 900, { s: 2 });
  await pick(0, F[0].locator("#custDrink"), "Oat Flat White");
  await pick(0, F[0].locator("#custStamps"), "2");
  await click(0, F[0].getByRole("button", { name: "Place Order" }));
  await F[0].locator("#custOrdersList .ticket").first().waitFor();
  await sleep(900);

  // 3 — barista sees it, adds a walk-in ----------------------------------------------------
  mark("barista queue");
  await sub(`The barista sees it <b>instantly</b>`);
  await camSel(1, "^^#colQueued", 900, { e: "whoosh", s: 1.15 });
  await click(1, F[1].locator("#tabQueue"), 500);
  await F[1].locator("#colQueued .ticket").first().waitFor();
  await camSel(1, "^^#colQueued", 900, { s: 1.6 });
  await sleep(1100);
  await sub(`Walk-ins join the <b>same queue</b>`);
  await type(1, F[1].locator("#walkinName"), "Liam", 90);
  await pick(1, F[1].locator("#walkinDrink"), "Double Espresso");
  await click(1, F[1].getByRole("button", { name: "Add Walk-in Order" }));
  await sleep(700);

  // 4 — brew -> ready -> QR ---------------------------------------------------------------
  mark("brew");
  await sub(`Tap. Brewing. Tap. <b>Ready.</b>`);
  await click(1, F[1].locator("#colQueued .ticket").first().getByRole("button", { name: /Start Brewing/ }));
  await F[1].locator("#colBrewing .ticket").first().waitFor();
  await sleep(500);
  await click(1, F[1].locator("#colBrewing .ticket").first().getByRole("button", { name: /Mark Ready/ }));
  await F[1].locator("#colReady .ticket .ticket-qr img").first().waitFor();
  await sub(`A one-time <b>stamp QR</b> appears on the ticket`);
  await camSel(1, "^^#colReady", 1000, { s: 1.7 });
  await sleep(1700);

  // 5 — customer scans ---------------------------------------------------------------------
  mark("scan");
  await sub(`Maya scans it — <b>stamps land</b> 🎉`);
  await camSel(0, "#custOrdersWrap", 900, { e: "whoosh", s: 1.7 });
  await click(0, F[0].locator("#tabCustomer"), 500); // the phone refreshes its card
  await F[0].getByRole("button", { name: /Claim \+/ }).first().waitFor();
  await camSel(0, "#custOrdersWrap", 600, { s: 1.7 });
  await click(0, F[0].getByRole("button", { name: /Claim \+/ }).first(), 700);
  await camSel(0, "#punchGrid", 1000);
  await F[0].locator("#punchGrid .slot.filled").first().waitFor();
  await sleep(1500);

  // 6 — a few coffees later: the card fills (fast-forward through the API) -------------------------
  mark("montage");
  await sub(`A few coffees later…`);
  const card0 = await F[0].locator("body").evaluate(() => localStorage.getItem("coffee_card_id"));
  for (let i = 0; i < 3; i++) {
    const o = await api(BARISTA, "/api/orders", { drink: ["Iced Caramel Latte", "Ceremonial Matcha", "Pour-Over Single Origin"][i], size: "Regular", stamps: 2, cardId: card0 });
    const id = o.order?.id;
    if (!id) continue;
    const adv = { barista: "Barista Marco", origin: BARISTA };
    await api(BARISTA, `/api/orders/${id}/advance`, adv);
    const ready = await api(BARISTA, `/api/orders/${id}/advance`, adv);
    if (ready.order?.stampCode) await api(CUSTOMER, `/api/cards/${card0}/claim`, { code: ready.order.stampCode });
    await F[0].locator("body").evaluate(() => loadCard());
    await sleep(900);
  }
  await F[0].locator("#voucherList .voucher code").first().waitFor({ timeout: 8000 });
  await sub(`Card full → <b>free coffee</b> unlocked ☕🎁`);
  await camSel(0, "#vouchersPanel", 1100, { s: 1.7 });
  await sleep(1800);
  const code = (await F[0].locator("#voucherList .voucher code").first().textContent()).trim();

  // 7 — barista redeems ----------------------------------------------------------------------
  mark("redeem");
  await sub(`Barista scans the reward — <b>one tap, no double-use</b>`);
  await click(1, F[1].locator("#tabBarista"), 400).catch(() => {});
  await camSel(1, "^#redeemCodeInput", 1000, { e: "whoosh", s: 2 });
  await type(1, F[1].locator("#redeemCodeInput"), code, 55);
  await click(1, F[1].getByRole("button", { name: "Redeem Free Coffee" }));
  await sleep(1600);

  // 8 — analytics ------------------------------------------------------------------------------
  mark("analytics");
  await sub(`And every cup becomes <b>live shop data</b> 📈`);
  await click(1, F[1].locator("#tabAnalytics"), 800);
  await F[1].locator("#funnelChart .bar-row").first().waitFor({ timeout: 8000 }).catch(() => {});
  await F[1].locator("html").evaluate(() => scrollTo(0, 0));
  await camSel(1, "#analyticsKpis", 1000, { s: 1.6, lift: false });
  await sleep(1500);
  await F[1].locator("#eventFeed").evaluate((el) => el.scrollIntoView({ block: "center", behavior: "smooth" }));
  await sleep(500);
  await camSel(1, "#eventFeed", 1100, { s: 1.5 });
  await sleep(1800);

  // 9 — CTA -----------------------------------------------------------------------------------
  mark("cta");
  await sub("");
  await card(`<h1>Loyalty. Orders. Analytics.<br><b>One QR away.</b></h1><p>Roast &amp; Ritual Coffee — built for your shop</p>`);
  await sleep(3400);
} finally {
  await cdp.send("Page.stopScreencast").catch(() => {});
  await sleep(300);
  await Promise.all(writes);
  // concat list with real frame durations, resampled to 30 fps by ffmpeg
  const lines = frames.map((fr, i) => `file '${fr.f}'\nduration ${Math.max(0.001, (frames[i + 1]?.t ?? fr.t + 0.1) - fr.t).toFixed(4)}`);
  lines.push(`file '${frames.at(-1).f}'`);
  fs.writeFileSync(OUT + "frames.txt", lines.join("\n"));
  await browser.close();
  console.log(`frames=${frames.length} seconds=${(frames.at(-1).t - frames[0].t).toFixed(1)}`);
}
