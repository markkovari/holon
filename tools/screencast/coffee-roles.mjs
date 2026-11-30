// Promo cut, three roles: the owner reads the busy hours, launches a promo and adds a seasonal coffee, a customer signs in at the
// kiosk with their phone and orders, the barista just sees who it is for and what to charge, and a guest
// shows what happens when someone scans their order's QR from behind.
// About 110 s, 1920x1080, 60 fps. Four real surfaces (kiosk, the customer's phone, barista, owner) share one
// stage; a scripted camera shows only the one where the action is, with bezier-eased zooms and pans,
// a visible cursor, high-contrast subtitles and a role label that changes colour with the role.
//
//   rm -rf target/state/coffee-stamp; cargo xtask host coffee-stamp &     # fresh shop on :3092
//   node tools/screencast/coffee-roles.mjs && bash tools/screencast/coffee-roles.sh
//
// Frames come from CDP screencast; it runs at half speed (K) and the encoder speeds it back up by
// picking frames, so the 60 fps is real, not interpolated.
import { chromium } from "playwright";
import fs from "node:fs";
import os from "node:os";
import { seed, call, login, BASE, BARISTA, OWNER, MEMBER_PASSWORD } from "./coffee-seed.mjs";

const PORT = new URL(BASE).port || "3092";
const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
// One origin per surface: localStorage is per origin, so the barista and owner stay signed in separately.
const ORIGIN = { kiosk: `http://127.0.0.1:${PORT}`, barista: `http://localhost:${PORT}`, owner: `http://${lan || "127.0.0.1"}:${PORT}` };
const OUT = new URL("./out/", import.meta.url).pathname;
const FRAMES = OUT + "frames/";
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(FRAMES, { recursive: true });

const K = 2; // record at 1/K speed; every duration below is video time
const W = 1920, H = 1080, GAP = 160;
const SLOTS = ["kiosk", "phone", "barista", "owner"];
const OFF = SLOTS.map((_, i) => i * (W + GAP));
const INNER = { phone: { x: 745, y: 74, w: 430, h: 932 } }; // the phone sits in the middle of its slot
const ROLE = { kiosk: "customer", phone: "customer", barista: "barista", owner: "owner" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * K));

const pane = (key, i) => {
  const inner = INNER[key];
  if (key === "phone") {
    return `<div class=slot style="left:${OFF[i]}px;background:radial-gradient(circle at 50% 40%,#17324a,#07111a)">
      <div class=tag style="left:0;background:var(--c)">📱 Customer's phone</div>
      <div class=bezel style="left:${inner.x - 16}px;top:${inner.y - 16}px;width:${inner.w + 32}px;height:${inner.h + 32}px"></div>
      <iframe id=p${i} style="position:absolute;left:${inner.x}px;top:${inner.y}px;width:${inner.w}px;height:${inner.h}px;border:0;border-radius:34px;background:#111" src="${ORIGIN.kiosk}/m/start"></iframe></div>`;
  }
  const label = { kiosk: ["var(--c)", "🧑 Customer · shop kiosk"], barista: ["var(--b)", "🧑‍🍳 Barista"], owner: ["var(--o)", "👩‍💼 Owner"] }[key];
  return `<div class=slot style="left:${OFF[i]}px"><div class=tag style="left:0;background:${label[0]}">${label[1]}</div>
    <iframe id=p${i} style="position:absolute;inset:0;width:${W}px;height:${H}px;border:0;background:#fff" src="${ORIGIN[key]}/${key === "kiosk" ? "" : key}"></iframe></div>`;
};

const STAGE = `<!doctype html><meta charset=utf-8><style>
:root{--c:#0ea5e9;--b:#f59e0b;--o:#8b5cf6;--bg:#0b0705}
html,body{margin:0;width:${W}px;height:${H}px;overflow:clip;background:var(--bg);font-family:-apple-system,"Inter",system-ui,sans-serif}
#world{position:absolute;left:0;top:0;width:${SLOTS.length * (W + GAP)}px;height:${H}px;transform-origin:0 0;will-change:transform}
.slot{position:absolute;top:0;width:${W}px;height:${H}px;background:#05070b}
.bezel{position:absolute;background:#000;border-radius:50px;box-shadow:0 0 0 3px #3b4a5a,0 30px 80px #000c}
.tag{position:absolute;top:-76px;font:800 42px system-ui;color:#fff;padding:8px 24px;border-radius:14px}
#cur{position:absolute;left:0;top:0;width:44px;height:44px;pointer-events:none;z-index:9;filter:drop-shadow(0 3px 5px #000a)}
.rip{position:absolute;width:20px;height:20px;margin:-10px 0 0 -10px;border:4px solid #fbbf24;border-radius:50%;pointer-events:none;z-index:8;opacity:0}
#sub{position:fixed;left:50%;bottom:44px;transform:translateX(-50%);max-width:1740px;text-align:center;
 font:900 60px/1.18 "Inter",system-ui,sans-serif;color:#fff;background:#000;padding:14px 34px 18px;border-radius:20px;
 border:4px solid #fff;box-shadow:0 10px 40px #000c;opacity:0;transition:opacity .25s;z-index:20;letter-spacing:-.5px}
#sub b{color:#ffd60a}
#sub .r{font:900 .52em/1 system-ui;letter-spacing:1.5px;padding:.22em .55em;border-radius:.4em;margin-right:.55em;vertical-align:.12em;color:#000;font-style:normal}
.r.c{background:var(--c)}.r.b{background:var(--b)}.r.o{background:var(--o);color:#fff}
#fade{position:fixed;inset:0;background:#000;opacity:0;z-index:15;pointer-events:none;transition:opacity .25s}
#pill{position:fixed;left:40px;top:34px;z-index:25;font:900 34px system-ui;letter-spacing:3px;color:#000;padding:12px 28px;border-radius:999px;
 border:4px solid #fff;box-shadow:0 8px 30px #000a;opacity:0;transition:opacity .3s,background .3s,color .3s}
#card{position:fixed;inset:0;background:radial-gradient(circle at 50% 40%,#3a1d0c,#0b0705);color:#fff;display:flex;flex-direction:column;
 align-items:center;justify-content:center;gap:26px;opacity:0;transition:opacity .5s;z-index:30;text-align:center;font-family:system-ui}
#card h1{font:900 124px/1.06 system-ui;margin:0;letter-spacing:-3px} #card h1 b{color:#ffd60a}
#card p{font:700 50px system-ui;margin:0;color:#f5e6d3}
#card .roles{display:flex;gap:22px;margin-top:10px}#card .roles i{font:900 44px system-ui;font-style:normal;padding:12px 30px;border-radius:16px;color:#000}
</style>
<div id=world>${SLOTS.map((k, i) => pane(k, i)).join("")}
 <svg id=cur viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.9L21 10.5z" fill="#fff" stroke="#000" stroke-width="1.6" stroke-linejoin="round"/></svg>
</div>
<div id=fade></div><div id=pill></div><div id=sub></div><div id=card></div>
<script>
const K=${K};
const bez=(x1,y1,x2,y2)=>{const f=(t,a,b)=>3*a*t*(1-t)*(1-t)+3*b*t*t*(1-t)+t*t*t;
 return x=>{if(x<=0)return 0;if(x>=1)return 1;let lo=0,hi=1,t=x;for(let i=0;i<30;i++){const v=f(t,x1,x2);if(Math.abs(v-x)<1e-5)break;v<x?lo=t:hi=t;t=(lo+hi)/2}return f(t,y1,y2)}};
const EASE={inout:bez(.65,0,.35,1),smooth:bez(.45,0,.2,1),whoosh:bez(.7,0,.2,1),out:bez(.16,1,.3,1)};
const world=document.getElementById('world'),cur=document.getElementById('cur');
const cam={x:${W / 2},y:${H / 2},s:1},pt={x:200,y:200};
function applyCam(){world.style.transform='translate('+(${W / 2}-cam.x*cam.s)+'px,'+(${H / 2}-cam.y*cam.s)+'px) scale('+cam.s+')'}
function applyCur(){cur.style.transform='translate('+pt.x+'px,'+pt.y+'px) scale('+Math.max(.8,1/Math.sqrt(cam.s))+')'}
const run=(ms0,step)=>new Promise(res=>{const ms=ms0*K;const t0=performance.now();(function f(n){const k=Math.min(1,(n-t0)/ms);step(k);k<1?requestAnimationFrame(f):res()})(t0)});
window.camTo=(x,y,s,ms,e='inout')=>{const a={...cam},E=EASE[e];return run(ms,k=>{const u=E(k);
 cam.x=a.x+(x-a.x)*u;cam.y=a.y+(y-a.y)*u;cam.s=Math.exp(Math.log(a.s)+(Math.log(s)-Math.log(a.s))*u);applyCam();applyCur()})};
window.curTo=(x,y,ms)=>{const a={...pt},dx=x-a.x,dy=y-a.y,d=Math.hypot(dx,dy)||1,bow=Math.min(120,d*.18),
 cx=a.x+dx/2-dy/d*bow,cy=a.y+dy/2+dx/d*bow,E=EASE.smooth;
 return run(ms,k=>{const u=E(k),v=1-u;pt.x=v*v*a.x+2*v*u*cx+u*u*x;pt.y=v*v*a.y+2*v*u*cy+u*u*y;applyCur()})};
window.curSet=(x,y)=>{pt.x=x;pt.y=y;applyCur()};
window.ripple=()=>{const r=document.createElement('div');r.className='rip';r.style.left=pt.x+'px';r.style.top=pt.y+'px';world.appendChild(r);
 cur.animate([{transform:cur.style.transform},{transform:cur.style.transform+' scale(.82)'},{transform:cur.style.transform}],{duration:220*K});
 r.animate([{opacity:.95,transform:'scale(1)'},{opacity:0,transform:'scale(4.5)'}],{duration:520*K,easing:'ease-out'}).onfinish=()=>r.remove()};
window.sub=(h)=>{const s=document.getElementById('sub');if(!h){s.style.opacity=0;return}s.innerHTML=h;s.style.opacity=1};
window.card=(h)=>{const c=document.getElementById('card');c.innerHTML=h||'';c.style.opacity=h?1:0};
const ROLES={customer:['CUSTOMER','var(--c)','#000'],barista:['BARISTA','var(--b)','#000'],owner:['OWNER','var(--o)','#fff']};
window.role=(r)=>{const p=document.getElementById('pill');if(!r){p.style.opacity=0;return}const [t,bg,fg]=ROLES[r];p.textContent=t;p.style.background=bg;p.style.color=fg;p.style.opacity=1};
// The camera is the only thing that moves the world. Focusing an element inside a pane (a Radix dialog returning focus on close)
// scrolls this page to reveal it, and a root overflow:clip does not stop that, so pin the scroll at the origin.
addEventListener("scroll",()=>{if(scrollX||scrollY)scrollTo(0,0)},true);
applyCam();applyCur();
</script>`;

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME || undefined,
  args: ["--disable-frame-rate-limit", "--disable-gpu-vsync"],
});
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const page = await ctx.newPage();

// --- the shop, before the camera rolls -----------------------------------------------------------
const { members } = await seed();
const binds = []; // every pairing id the kiosk was handed: sign-in codes, and the QR on an order
ctx.on("response", async (r) => {
  if (r.request().method() !== "POST") return;
  const u = r.url();
  const body = async () => r.json().catch(() => ({}));
  if (u.endsWith("/api/kiosk/pair")) binds.push((await body()).id);
  else if (u.endsWith("/api/orders")) binds.push((await body()).bind?.id);
  else if (u.endsWith("/reset")) binds.push((await body()).bind?.id);
});
await page.setContent(STAGE);
const F = SLOTS.map((_, i) => page.frameLocator(`#p${i}`));
const at = Object.fromEntries(SLOTS.map((k, i) => [k, i]));
await page.locator("#p0").waitFor();
await sleep(1500);

// staff are signed in already; the phone remembers Maya. DOM-level actions only: Playwright's own
// fill/click would scroll an off-screen pane into view.
// The native setter, not `el.value =`: React keeps its own copy of a controlled input's value and ignores an input event
// whose value it already believes.
const setValue = (loc, v) => loc.evaluate((el, v) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}, v);
for (const [k, who] of [["barista", BARISTA], ["owner", OWNER]]) {
  await setValue(F[at[k]].locator("#email"), who.email);
  await setValue(F[at[k]].locator("#password"), who.password);
  await F[at[k]].locator("#loginBtn").evaluate((el) => el.click());
}
// Browser-style page zoom on the staff screens (a 1920x1080 window at 140%): big text, nothing hidden.
for (const k of ["barista", "owner"]) await F[at[k]].locator("html").evaluate((el, z) => { el.style.zoom = z; }, 1.4);
await F[at.phone].locator("html").evaluate((_, t) => localStorage.setItem("coffee_customer_token", t), members.Maya);
await F[at.owner].locator("#tabOverview").waitFor({ state: "visible" });
await F[at.barista].locator("#colQueued").waitFor({ state: "visible" });

// --- helpers -------------------------------------------------------------------------------------
const rectOf = async (loc) =>
  loc.evaluate((el) => {
    let r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight) { el.scrollIntoView({ block: "center", behavior: "instant" }); r = el.getBoundingClientRect(); }
    // page zoom: rects come back in CSS px, the pane is ZOOM x bigger on screen
    const z = parseFloat(document.documentElement.style.zoom) || 1;
    return { x: r.x * z, y: r.y * z, w: r.width * z, h: r.height * z };
  });
const toWorld = (p, r) => {
  const k = SLOTS[p], i = INNER[k] || { x: 0, y: 0 };
  return { x: OFF[p] + i.x + r.x, y: i.y + r.y, w: r.w, h: r.h };
};
// The camera never looks past the edge of the surface it is filming, so a zoom on an edge element
// shows more of the app instead of the dark gap and the neighbouring surface.
const clampTo = (p, cx, cy, s) => {
  const k = SLOTS[p], i = INNER[k] || { x: 0, y: 0, w: W, h: H };
  const x0 = OFF[p] + i.x, y0 = i.y, hw = W / (2 * s), hh = H / (2 * s);
  const fit = (c, lo, size, half) => (size <= 2 * half ? lo + size / 2 : Math.min(Math.max(c, lo + half), lo + size - half));
  return [fit(cx, x0, i.w, hw), fit(cy, y0, i.h, hh)];
};
// Moving to another surface is a quick dip to black, not a pan: a pan would sweep across the others.
const camTo = async (p, cx, cy, s, ms, e, cut) => {
  const args = [...clampTo(p, cx, cy, s), s];
  if (!cut) return page.evaluate(([x, y, s, ms, e]) => window.camTo(x, y, s, ms, e), [...args, ms, e]);
  await page.evaluate(() => { document.getElementById("fade").style.opacity = 1; });
  await sleep(220);
  await page.evaluate(([x, y, s]) => window.camTo(x, y, s, 1, "inout"), args);
  await sleep(60);
  await page.evaluate(() => { document.getElementById("fade").style.opacity = 0; });
  await sleep(220);
};
const cam = async (p, r, ms = 1100, { s: forced, e = "inout", bias = 0, lift = true, cut = false } = {}) => {
  const w = toWorld(p, r);
  const fit = Math.min((W * 0.9) / w.w, (H * 0.58) / w.h);
  const s = Math.max(1, Math.min(2.4, forced ? Math.min(forced, (W * 0.9) / w.w, (H * 0.8) / w.h) : fit));
  await camTo(p, w.x + w.w / 2, w.y + w.h / 2 + bias + (lift ? 170 / s : 0), s, ms, e, cut);
};
// Frame a fixed spot of a surface, in that surface's own 1920x1080 pixels.
const camAt = (p, x, y, s, ms = 1000, e = "inout", cut = false) =>
  camTo(p, OFF[p] + (INNER[SLOTS[p]]?.x || 0) + x, (INNER[SLOTS[p]]?.y || 0) + y, s, ms, e, cut);
const camSel = async (p, sel, ms, o) => {
  const ups = sel.match(/^\^*/)[0].length; // each leading ^ frames one level up
  let l = F[p].locator(sel.slice(ups)).first();
  for (let i = 0; i < ups; i++) l = l.locator("xpath=..");
  return cam(p, await rectOf(l), ms, o);
};
const say = (r, h) => page.evaluate(([r, h]) => { sub(h ? `<i class="r ${r[0]}">${r.toUpperCase()}</i>${h}` : ""); }, [r, h]);
const sayPlain = (h) => page.evaluate((h) => sub(h), h);
const role = (r) => page.evaluate((r) => role(r), r);
const card = (h) => page.evaluate((h) => card(h), h);
const target = async (p, loc) => { const r = toWorld(p, await rectOf(loc)); return { x: r.x + r.w * 0.5, y: r.y + r.h * 0.5 }; };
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
const scene = async (p, ms = 900) => { await role(ROLE[SLOTS[p]]); };

// --- capture -------------------------------------------------------------------------------------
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
const mark = (l) => console.log(String(((Date.now() - T0) / 1000 / K).toFixed(1)).padStart(5), l);

await page.evaluate(() => {
  camTo(960, 540, 1, 1, "inout");
  curSet(1100, 700);
  card(`<h1>Three people.<br>One <b>coffee shop.</b></h1><div class=roles><i style="background:var(--c)">CUSTOMER</i><i style="background:var(--b)">BARISTA</i><i style="background:var(--o);color:#fff">OWNER</i></div>`);
});
await sleep(400);
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 78, maxWidth: W, maxHeight: H, everyNthFrame: 1 });

try {
  mark("hook");
  await sleep(2600);
  await card("");

  // 1 — OWNER reads the busy hours ------------------------------------------------------------------
  mark("owner trends");
  await role("owner");
  await say("owner", `When are you <b>busiest</b>? Opening to closing, at a glance`);
  await camAt(at.owner, 960, 330, 1.0, 1100, "inout", true);
  await click(at.owner, F[at.owner].locator("#tabTrends"), 700);
  await F[at.owner].locator("#hourChart .bar").first().waitFor();
  await F[at.owner].locator("html").evaluate(() => scrollTo(0, 0));
  await camSel(at.owner, "#trendSummary", 1000, { s: 1.0, lift: false });
  await sleep(1000);
  await camSel(at.owner, "#hourChart", 1100, { s: 1.0 });
  await sleep(1300);
  await say("owner", `Which coffees? How big are the orders? <b>Filter anything</b>`);
  await click(at.owner, F[at.owner].locator('#fItems .chip[data-v="3+"]'), 800);
  await sleep(1400);
  await F[at.owner].locator("#fDrink").evaluate((el) => { el.value = "Ceremonial Matcha"; el.dispatchEvent(new Event("change", { bubbles: true })); });
  await goTo(at.owner, F[at.owner].locator("#fDrink"), 700);
  await sleep(1300);
  await click(at.owner, F[at.owner].locator("#resetFilters"), 700);
  await sleep(700);
  await say("owner", `Busy weekdays, quiet afternoons: <b>staff and bake to match</b>`);
  await camSel(at.owner, "#heatmap", 1100, { s: 1.0 });
  await sleep(2000);

  // 2 — OWNER launches a promo ------------------------------------------------------------------
  mark("owner promo");
  await say("owner", `Quiet afternoon? Launch a <b>promo</b> in seconds`);
  await F[at.owner].locator("html").evaluate(() => scrollTo(0, 0));
  await camAt(at.owner, 960, 330, 1.0, 900);
  await click(at.owner, F[at.owner].locator("#tabPromos"), 700);
  await camAt(at.owner, 960, 300, 1.0, 900);
  await type(at.owner, F[at.owner].locator("#promoTitle"), "Rainy-day flat white", 70);
  await click(at.owner, F[at.owner].locator("#createPromo"), 600);
  await F[at.owner].locator('.promo[data-state="draft"]').first().waitFor();
  await camAt(at.owner, 960, 520, 1.0, 900);
  await say("owner", `One tap: <b>inbox + email</b> to every member`);
  await click(at.owner, F[at.owner].locator(".sendPromo").first(), 700);
  await click(at.owner, F[at.owner].locator("#confirmYes"), 600);
  await F[at.owner].locator(".promoResult").first().waitFor();
  await sleep(1500);

  // 2b — OWNER adds a seasonal coffee, and the kiosk offers it at once --------------------------------
  mark("owner menu");
  await say("owner", `Make the menu yours: add a <b>seasonal</b> coffee`);
  await F[at.owner].locator("html").evaluate(() => scrollTo(0, 0));
  await camAt(at.owner, 960, 330, 1.0, 900);
  await click(at.owner, F[at.owner].locator("#tabMenu"), 700);
  await camAt(at.owner, 960, 420, 1.0, 900);
  await type(at.owner, F[at.owner].locator("#menuName"), "Maple Latte", 70);
  await type(at.owner, F[at.owner].locator("#menuDesc"), "Tastes like a Canadian autumn", 40);
  await type(at.owner, F[at.owner].locator("#menuPrice"), "5.40", 90);
  await type(at.owner, F[at.owner].locator("#menuCategory"), "Seasonal", 60);
  await click(at.owner, F[at.owner].locator("#menuSeasonal"), 600);
  await say("owner", `Start and end dates: it <b>comes and goes</b> by itself`);
  await sleep(1400);
  await click(at.owner, F[at.owner].locator("#menuSave"), 700);
  await F[at.owner].locator('.menuItem[data-state="in-season"]', { hasText: "Maple Latte" }).waitFor();
  await camSel(at.owner, '.menuItem:has-text("Maple Latte")', 1000, { s: 1.0 });
  await sleep(1600);

  mark("kiosk menu");
  await role("customer");
  await say("customer", `It's on the kiosk <b>right away</b>, with a 🍂 badge`);
  await page.evaluate((i) => { const f = document.getElementById("p" + i); f.src = f.src; }, at.kiosk);
  await F[at.kiosk].locator('#menu .drink[data-drink="Maple Latte"]').waitFor({ timeout: 15000 });
  await camAt(at.kiosk, 960, 540, 1.0, 1100, "inout", true);
  await sleep(2600);

  // 3 — CUSTOMER signs in at the kiosk with their phone -----------------------------------------
  mark("kiosk sign-in");
  await role("customer");
  await say("customer", `Sign in with your phone: scan, tap <b>“It was me”</b>`);
  await sleep(600);
  await click(at.kiosk, F[at.kiosk].locator("#signInBtn"), 800);
  await F[at.kiosk].locator("#pairQr svg, #pairQr img").first().waitFor();
  await camSel(at.kiosk, "#pairQr", 900, { s: 1.3, lift: false });
  await sleep(900);
  await page.evaluate(([i, url]) => { document.getElementById("p" + i).src = url; }, [at.phone, `${ORIGIN.kiosk}/m/${binds.at(-1)}`]);
  await F[at.phone].locator("#itWasMe").waitFor();
  await camSel(at.phone, "#itWasMe", 1100, { cut: true, s: 1.5, lift: false });
  await sleep(1000);
  await click(at.phone, F[at.phone].locator("#itWasMe"), 800);
  await sleep(900);

  // 4 — CUSTOMER orders her usual with the promo ---------------------------------------------------
  mark("kiosk order");
  await say("customer", `The screen says who you are: <b>stamps, offers, free coffee</b>`);
  await F[at.kiosk].locator("#banner").filter({ hasText: "Maya" }).waitFor({ timeout: 15000 });
  await camAt(at.kiosk, 960, 330, 1.15, 1100, "inout", true);
  await sleep(1300);
  await say("customer", `Her usual, two coffees: <b>one tap</b>`);
  await click(at.kiosk, F[at.kiosk].locator("#usualRow .usual", { hasText: "Oat Flat White" }).first(), 800);
  await camSel(at.kiosk, "#cart", 900, { s: 1.35 });
  await sleep(700);
  await say("customer", `The promo is waiting: <b>−20%</b>`);
  await click(at.kiosk, F[at.kiosk].locator("#offers .offer").first(), 700);
  await sleep(700);
  await click(at.kiosk, F[at.kiosk].locator("#orderBtn"), 800);
  await say("customer", `Pay at the counter. <b>Her stamp counts when she does</b>`);
  await F[at.kiosk].locator("#confirm:not(.hidden)").waitFor();
  await camAt(at.kiosk, 960, 540, 1.2, 1000);
  await sleep(2000);

  // 5 — BARISTA sees who it is for and what to charge -------------------------------------------------
  mark("barista");
  await role("barista");
  await say("barista", `The ticket says <b>who it's for</b> and <b>what to charge</b>`);
  await camSel(at.barista, "^^#colQueued", 1000, { cut: true, s: 1.2 });
  await F[at.barista].locator('.ticket[data-status="queued"]').first().waitFor({ timeout: 15000 });
  await sleep(1800);
  await say("barista", `Brew. Ready. <b>Paid ✓ and handed over.</b> No scanning, no questions`);
  await click(at.barista, F[at.barista].locator(".ticket .advance").first(), 800);
  await F[at.barista].locator('.ticket[data-status="brewing"]').first().waitFor();
  await sleep(500);
  await click(at.barista, F[at.barista].locator(".ticket .advance").first(), 700);
  await F[at.barista].locator('.ticket[data-status="ready"]').first().waitFor();
  await camSel(at.barista, '.ticket[data-status="ready"]', 900, { s: 1.6 });
  await sleep(1100);
  await click(at.barista, F[at.barista].locator(".ticket .advance").first(), 800);
  await sleep(1000);

  // 6 — CUSTOMER: paid, stamp on the card -----------------------------------------------------------
  mark("stamp");
  await role("customer");
  await say("customer", `Paid ✓. The stamp counts: <b>one closer to a free coffee</b>`);
  await camAt(at.kiosk, 960, 540, 1.2, 1000, "inout", true);
  await F[at.kiosk].locator("#confirmApproved").waitFor({ state: "visible", timeout: 15000 });
  await sleep(1500);
  await click(at.kiosk, F[at.kiosk].locator("#confirmDone"), 700);
  await camSel(at.kiosk, "#card", 1000, { s: 1.5 });
  await sleep(1800);

  // 7 — a guest, and someone scanning the QR from behind -----------------------------------------------
  mark("guest and QR");
  await say("customer", `No account? Order as a <b>guest</b>`);
  await camAt(at.kiosk, 960, 540, 1.0, 900);
  await click(at.kiosk, F[at.kiosk].locator("#signOutBtn"), 700);
  await sleep(700);
  for (const d of ["Ceremonial Matcha", "Ceremonial Matcha", "Iced Caramel Latte"]) {
    await click(at.kiosk, F[at.kiosk].locator(`#menu .drink[data-drink="${d}"]`), 700);
  }
  await click(at.kiosk, F[at.kiosk].locator("#orderBtn"), 800);
  await F[at.kiosk].locator("#bindQr svg, #bindQr img").first().waitFor();
  await say("customer", `Scan the order's QR to <b>collect a stamp</b>`);
  await camAt(at.kiosk, 960, 540, 1.2, 1000);
  await sleep(1500);
  // Eve, standing behind, scans first.
  await F[at.phone].locator("html").evaluate((_, t) => localStorage.setItem("coffee_customer_token", t), members.Eve);
  await page.evaluate(([i, url]) => { document.getElementById("p" + i).src = url; }, [at.phone, `${ORIGIN.kiosk}/m/${binds.at(-1)}`]);
  await F[at.phone].locator("#confirmOrder:not(.hidden) #itWasMe, #itWasMe").first().waitFor();
  await say("customer", `Someone behind you scans it first…`);
  await camSel(at.phone, "#phoneOrder", 1100, { cut: true, s: 1.4, lift: false });
  await sleep(1200);
  await click(at.phone, F[at.phone].locator("#itWasMe"), 800);
  await sleep(700);
  await camAt(at.kiosk, 960, 540, 1.2, 1000, "inout", true);
  await F[at.kiosk].locator("#confirmIdentity").filter({ hasText: "Eve" }).waitFor({ timeout: 15000 });
  await say("customer", `The screen shows <b>their name</b>, not yours. Tap “Not you?”`);
  await sleep(2000);
  await click(at.kiosk, F[at.kiosk].locator("#notYou"), 800);
  await F[at.kiosk].locator("#confirmIdentity").filter({ hasText: /guest/i }).waitFor({ timeout: 10000 });
  await say("customer", `Fresh QR. <b>Now you scan.</b>`);
  await sleep(1400);
  await F[at.phone].locator("html").evaluate((_, t) => localStorage.setItem("coffee_customer_token", t), members.Maya);
  await page.evaluate(([i, url]) => { document.getElementById("p" + i).src = url; }, [at.phone, `${ORIGIN.kiosk}/m/${binds.at(-1)}`]);
  await F[at.phone].locator("#itWasMe").waitFor();
  await camSel(at.phone, "#phoneOrder", 1100, { cut: true, s: 1.4, lift: false });
  await sleep(900);
  await click(at.phone, F[at.phone].locator("#itWasMe"), 800);
  await camAt(at.kiosk, 960, 540, 1.2, 1000, "inout", true);
  await F[at.kiosk].locator("#confirmIdentity").filter({ hasText: "Maya" }).waitFor({ timeout: 15000 });
  await sleep(2200);

  // 8 — OWNER sees today land --------------------------------------------------------------------
  mark("owner today");
  await role("owner");
  await say("owner", `Today's orders appear as they <b>happen</b>`);
  await F[at.owner].locator("html").evaluate(() => scrollTo(0, 0));
  await click(at.owner, F[at.owner].locator("#tabTrends"), 400).catch(() => {});
  await camAt(at.owner, 960, 330, 1.0, 1000, "inout", true);
  await click(at.owner, F[at.owner].locator("#rangeToday"), 700);
  await sleep(1200);
  await camSel(at.owner, "#hourChart", 1000, { s: 1.0 });
  await sleep(2400);

  // 8 — CTA --------------------------------------------------------------------------------------
  mark("cta");
  await role(null);
  await sayPlain("");
  await card(`<h1>Every role.<br><b>One app.</b></h1><p>Roast &amp; Ritual Coffee</p>`);
  await sleep(3200);
} finally {
  await cdp.send("Page.stopScreencast").catch(() => {});
  await sleep(300);
  await Promise.all(writes);
  const lines = frames.map((fr, i) => `file '${fr.f}'\nduration ${Math.max(0.001, (frames[i + 1]?.t ?? fr.t + 0.1) - fr.t).toFixed(4)}`);
  lines.push(`file '${frames.at(-1).f}'`);
  fs.writeFileSync(OUT + "frames.txt", lines.join("\n"));
  await browser.close();
  console.log(`frames=${frames.length} real=${(frames.at(-1).t - frames[0].t).toFixed(1)}s video≈${((frames.at(-1).t - frames[0].t) / K).toFixed(1)}s`);
}
