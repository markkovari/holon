// coffee-stamp in a real browser: the kiosk, the customer's phone, the barista queue and the owner's trends
// against one running shop. Needs a fresh shop:  rm -rf target/state/coffee-stamp; cargo xtask host coffee-stamp
// COFFEE_URL overrides the address; CHROME points Playwright at a Chromium it did not download itself.
const { test, expect } = require('@playwright/test');

const BASE = process.env.COFFEE_URL || 'http://127.0.0.1:3092';
const RUN = Date.now().toString(36);
const tokens = {};

test.use({ launchOptions: { executablePath: process.env.CHROME || undefined } });

const api = (request) => async (method, path, data, who) => {
  const res = await request.fetch(BASE + path, { method, data, headers: who ? { authorization: `Bearer ${tokens[who]}` } : {} });
  return { status: res.status(), body: await res.json().catch(() => ({})) };
};

test.describe.serial('coffee-stamp screens', () => {
  let call;
  test.beforeAll(async ({ playwright }) => {
    call = api(await playwright.request.newContext());
    const login = async (who, email, password) => {
      tokens[who] = (await call('POST', '/api/login', { email, password })).body.access_token;
    };
    await call('POST', '/api/staff/bootstrap', { name: 'Olga', email: 'owner@shop.test', password: 'ownerpass1' });
    await login('owner', 'owner@shop.test', 'ownerpass1');
    await call('POST', '/api/staff', { name: 'Marco', email: 'marco@shop.test', password: 'baristapw1', role: 'barista' }, 'owner');
    for (const [who, name] of [['maya', 'Maya'], ['eve', 'Eve']]) {
      await call('POST', '/api/register', { name, email: `${who}.${RUN}@x.test`, password: 'memberpass1' });
      await login(who, `${who}.${RUN}@x.test`, 'memberpass1');
    }
    await call('POST', '/api/owner/demo-data', { days: 14 }, 'owner'); // 409 on a later run is fine
  });

  const staffPage = async (browser, path, email, password) => {
    const page = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
    await page.goto(BASE + path);
    await page.fill('#email', email);
    await page.fill('#password', password);
    await page.click('#loginBtn');
    return page;
  };
  const kioskPage = async (browser) => {
    const page = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
    await page.goto(BASE + '/kiosk');
    return page;
  };
  const phonePage = async (browser, who) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript((t) => localStorage.setItem('coffee_customer_token', t), tokens[who]);
    return ctx.newPage();
  };
  const orderOnKiosk = async (kiosk, drinks) => {
    for (const d of drinks) await kiosk.locator(`#menu .drink[data-drink="${d}"]`).click();
    const placed = kiosk.waitForResponse((r) => r.url().endsWith('/api/orders') && r.request().method() === 'POST');
    await kiosk.click('#orderBtn');
    return (await (await placed).json());
  };

  test('a guest orders two coffees, a phone binds the order, the barista takes the payment and the stamp lands', async ({ browser }) => {
    const kiosk = await kioskPage(browser);
    await expect(kiosk.locator('#banner')).toContainText('Guest');
    const { order, bind } = await orderOnKiosk(kiosk, ['Oat Flat White', 'Oat Flat White', 'Double Espresso']);
    expect(order).toMatchObject({ itemCount: 3, priceCents: 1140, cardId: null });
    await expect(kiosk.locator('#confirm')).toBeVisible();
    await expect(kiosk.locator('#bindQr svg, #bindQr img').first()).toBeVisible();
    await expect(kiosk.locator('#confirmIdentity')).toContainText(/guest/i);

    const phone = await phonePage(browser, 'maya');
    await phone.goto(`${BASE}/m/${bind.id}`);
    await expect(phone.locator('#phoneOrder')).toContainText(`#${order.orderNumber}`);
    await phone.click('#itWasMe');
    await expect(kiosk.locator('#confirmIdentity')).toContainText('Maya', { timeout: 8000 });

    const barista = await staffPage(browser, '/barista', 'marco@shop.test', 'baristapw1');
    const ticket = barista.locator(`.ticket[data-id="${order.id}"]`);
    await expect(ticket).toContainText('Maya');
    await expect(ticket).toContainText('11.40');
    for (let i = 0; i < 3; i++) await ticket.locator('.advance').click(); // start brewing, ready, paid and handed over
    await expect(kiosk.locator('#confirmApproved')).toBeVisible({ timeout: 8000 });
    expect((await call('GET', '/api/me/card', null, 'maya')).body.card.stamps).toBe(1);
  });

  test('someone scans the QR from behind: the kiosk shows the wrong name and "Not you?" starts over', async ({ browser }) => {
    const kiosk = await kioskPage(browser);
    const { order, bind } = await orderOnKiosk(kiosk, ['Ceremonial Matcha']);
    expect((await call('POST', `/api/kiosk/pair/${bind.id}/approve`, { approve: true }, 'eve')).status).toBe(200);
    await expect(kiosk.locator('#confirmIdentity')).toContainText('Eve', { timeout: 8000 });

    const reset = kiosk.waitForResponse((r) => r.url().endsWith('/reset'));
    await kiosk.click('#notYou');
    const fresh = (await (await reset).json()).bind;
    await expect(kiosk.locator('#confirmIdentity')).toContainText(/guest/i);
    expect(fresh.id).not.toBe(bind.id);
    expect((await call('POST', `/api/kiosk/pair/${fresh.id}/approve`, { approve: true }, 'maya')).status).toBe(200);
    await expect(kiosk.locator('#confirmIdentity')).toContainText('Maya', { timeout: 8000 });
    expect((await call('GET', `/api/orders/${order.id}/status`)).body.boundTo).toBe('Maya');
  });

  test('a customer signed in before ordering sees the offer, the cart and a free price drop', async ({ browser }) => {
    const promo = (await call('POST', '/api/promos', { title: 'Rainy day', percentOff: 20, validDays: 7 }, 'owner')).body.promo;
    await call('POST', `/api/promos/${promo.id}/send`, null, 'owner');

    const kiosk = await kioskPage(browser);
    await kiosk.click('#signInBtn');
    const pair = kiosk.waitForResponse((r) => r.url().endsWith('/api/kiosk/pair') && r.request().method() === 'POST');
    const { id } = await (await pair).json();
    await expect(kiosk.locator('#pairQr svg, #pairQr img').first()).toBeVisible();
    const phone = await phonePage(browser, 'maya');
    await phone.goto(`${BASE}/m/${id}`);
    await phone.click('#itWasMe');
    await expect(kiosk.locator('#banner')).toContainText('Maya', { timeout: 8000 });

    await kiosk.locator('#menu .drink[data-drink="Oat Flat White"]').click();
    await kiosk.locator('#offers .offer').first().click();
    await expect(kiosk.locator('#total')).toContainText('3.36');
    const placed = kiosk.waitForResponse((r) => r.url().endsWith('/api/orders') && r.request().method() === 'POST');
    await kiosk.click('#orderBtn');
    expect((await (await placed).json()).order).toMatchObject({ boundTo: 'Maya', discountCents: 84, chargeCents: 336 });
  });

  test('the owner opens Trends: hours from opening to closing, filters that change the numbers', async ({ browser }) => {
    const owner = await staffPage(browser, '/owner', 'owner@shop.test', 'ownerpass1');
    await owner.click('#tabTrends');
    await expect(owner.locator('#hourChart .bar').first()).toBeVisible();
    expect(await owner.locator('#hourChart .bar').count()).toBeGreaterThanOrEqual(11);
    await expect(owner.locator('#heatmap .hm-cell').first()).toBeVisible();
    const before = await owner.locator('#trendSummary').innerText();

    await owner.locator('#fItems .chip[data-v="3+"]').click();
    await expect(owner.locator('#trendSummary')).not.toHaveText(before);
    await owner.locator('#fItems .chip[data-v="3+"]').click(); // back to any, if the chip toggles
    await owner.selectOption('#fDrink', 'Ceremonial Matcha');
    await expect(owner.locator('#trendSummary')).not.toHaveText(before);
  });

  test('the owner adds a seasonal coffee on the Menu tab and the kiosk offers it; hiding it takes it away again', async ({ browser }) => {
    const name = `Maple Latte ${RUN}`;
    const owner = await staffPage(browser, '/owner', 'owner@shop.test', 'ownerpass1');
    await owner.click('#tabMenu');
    await owner.fill('#menuName', name);
    await owner.fill('#menuDesc', 'Tastes like a Canadian autumn');
    await owner.fill('#menuPrice', '5.40');
    await owner.fill('#menuCategory', 'Seasonal');
    await owner.check('#menuSeasonal');
    await owner.click('#menuSave');
    const card = owner.locator('.menuItem', { hasText: name });
    await expect(card).toHaveAttribute('data-state', 'in-season');
    await expect(card).toContainText('5.40');

    const kiosk = await kioskPage(browser);
    const tile = kiosk.locator(`#menu .drink[data-drink="${name}"]`);
    await expect(tile).toBeVisible();
    await expect(tile).toContainText('Seasonal');
    await expect(tile).toContainText('5.40');
    await tile.click();
    await expect(kiosk.locator('#total')).toContainText('5.40');

    await card.locator('.menuHide').click();
    await expect(card).toHaveAttribute('data-state', 'hidden');
    const fresh = await kioskPage(browser);
    await expect(fresh.locator('#menu .drink').first()).toBeVisible();
    await expect(fresh.locator(`#menu .drink[data-drink="${name}"]`)).toHaveCount(0);

    await card.locator('.menuDelete').click();
    await owner.click('#confirmYes');
    await expect(owner.locator('.menuItem', { hasText: name })).toHaveCount(0);
  });
});
