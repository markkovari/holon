// Screencast: Roast & Ritual Coffee — Event-Driven Order Queue, QR Stamp Card & Analytics.
// Customer opens card & places orders, barista works the live KDS queue (auto-minting pickup
// Stamp QRs on Ready), customer scans to unlock a Free Coffee Voucher, barista redeems it,
// and the Analytics & Events tab displays real analytics:telemetry funnels, top drinks & event:bus log.
import { chromium } from "playwright";

const BASE = process.env.COFFEE_URL || "http://127.0.0.1:3092";
const OUT = new URL("./videos/coffee-stamp/", import.meta.url).pathname;
const W = 980, H = 760;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({
  viewport: { width: W, height: H },
  recordVideo: { dir: OUT, size: { width: W, height: H } },
});
const page = await ctx.newPage();

try {
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector("#custName");
  await sleep(700);

  // 1. Customer opens card & places Order #101 (Oat Flat White, +2 Bonus Stamps).
  await page.fill("#custName", "Maya");
  await page.fill("#custEmail", "maya@coffee.test");
  await page.getByRole("button", { name: "Open Card" }).click();
  await page.waitForSelector("#punchGrid .slot");
  await sleep(700);

  await page.selectOption("#custDrink", "Oat Flat White");
  await page.selectOption("#custStamps", "2");
  await page.getByRole("button", { name: "Place Order" }).click();
  await page.waitForSelector("#custOrdersList .ticket");
  await sleep(900);

  // 2. Barista Order Queue (Live KDS): add walk-in order, brew & ready Maya's #101.
  await page.click("#tabQueue");
  await page.waitForSelector("#colQueued .ticket");
  await sleep(700);
  await page.fill("#walkinName", "Liam");
  await page.selectOption("#walkinDrink", "Double Espresso");
  await page.getByRole("button", { name: "Add Walk-in Order" }).click();
  await sleep(700);

  // Advance #101: Queued -> Brewing -> Ready (+ auto-minted Stamp QR).
  await page.locator("#colQueued .ticket").first().getByRole("button", { name: /Start Brewing/ }).click();
  await page.waitForSelector("#colBrewing .ticket");
  await sleep(700);
  await page.locator("#colBrewing .ticket").first().getByRole("button", { name: /Mark Ready/ }).click();
  await page.waitForSelector("#colReady .ticket .ticket-qr img");
  await sleep(1400);

  // 3. Customer scans pickup QR (+2 stamps -> 2/4) and places Order #103.
  await page.locator("#colReady .ticket").first().getByRole("button", { name: /Scan as Customer/ }).click();
  await page.waitForSelector("#punchGrid .slot.filled");
  await sleep(1000);

  await page.selectOption("#custDrink", "Iced Caramel Latte");
  await page.selectOption("#custStamps", "2");
  await page.getByRole("button", { name: "Place Order" }).click();
  await sleep(700);

  // 4. Barista brews & readies #103 -> Customer claims -> 4/4 -> Free Coffee Voucher unlocked!
  await page.click("#tabQueue");
  await sleep(500);
  await page.locator("#colReady .ticket").first().getByRole("button", { name: /Picked Up/ }).click();
  await sleep(500);
  await page.locator("#colQueued .ticket").last().getByRole("button", { name: /Start Brewing/ }).click();
  await sleep(1100);
  await page.locator("#colBrewing .ticket").first().getByRole("button", { name: /Mark Ready/ }).click();
  await sleep(1000);
  await page.locator("#colReady .ticket").last().getByRole("button", { name: /Scan as Customer/ }).click();
  await page.waitForSelector("#voucherList .voucher code");
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }));
  await sleep(1500);

  const voucherCode = (await page.locator("#voucherList .voucher code").first().textContent()).trim();

  // 5. Barista redeems Free Coffee Voucher on Counter tab.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.click("#tabBarista");
  await sleep(500);
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }));
  await page.fill("#redeemCodeInput", voucherCode);
  await page.getByRole("button", { name: "Redeem Free Coffee" }).click();
  await sleep(900);

  // 6. Switch to Analytics & Events tab (analytics:telemetry funnel, top drinks, event:bus log).
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.click("#tabAnalytics");
  await page.waitForSelector("#funnelChart .bar-row");
  await sleep(1400);
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }));
  await sleep(2200);
} finally {
  await ctx.close();
  await browser.close();
}
console.log("done");
