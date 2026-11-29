// coffee-stamp over HTTP: roles, identity at the kiosk, the purchase approval, and the owner's trends.
// Needs a fresh shop:  rm -rf target/state/coffee-stamp; cargo xtask host coffee-stamp   (COFFEE_URL to override)
const { test, expect } = require('@playwright/test');

const BASE = process.env.COFFEE_URL || 'http://127.0.0.1:3092';
const tokens = {};
let promo, memberOrder, guestOrder, guestBind;

const api = (request) => async (method, path, data, who) => {
  const res = await request.fetch(BASE + path, {
    method,
    data,
    headers: who ? { authorization: `Bearer ${tokens[who]}` } : {},
  });
  return { status: res.status(), body: await res.json().catch(() => ({})) };
};
const espresso = (qty) => ({ drink: 'Double Espresso', qty });
// The shop runs on UTC+1 (apps/coffee-stamp.toml): its "today" for seasons.
const shopDay = (plusDays = 0) => new Date(Date.now() + 3600e3 + plusDays * 86400e3).toISOString().slice(0, 10);

test.describe.serial('coffee-stamp', () => {
  let call;
  const card = async (who) => (await call('GET', '/api/me/card', null, who)).body;
  const advance = (o) => call('POST', `/api/orders/${o.id}/advance`, {}, 'barista');

  test.beforeAll(async ({ playwright }) => {
    call = api(await playwright.request.newContext());
    const login = async (who, email, password) => {
      tokens[who] = (await call('POST', '/api/login', { email, password })).body.access_token;
    };
    expect((await call('POST', '/api/staff/bootstrap', { name: 'Olga', email: 'owner@shop.test', password: 'ownerpass1' })).status).toBe(201);
    await login('owner', 'owner@shop.test', 'ownerpass1');
    await call('POST', '/api/staff', { name: 'Marco', email: 'marco@shop.test', password: 'baristapw1', role: 'barista' }, 'owner');
    await login('barista', 'marco@shop.test', 'baristapw1');
    for (const [who, name] of [['maya', 'Maya'], ['eve', 'Eve']]) {
      await call('POST', '/api/register', { name, email: `${who}@x.test`, password: 'memberpass1' });
      await login(who, `${who}@x.test`, 'memberpass1');
    }
  });

  test('the first owner can only be set up once', async () => {
    expect((await call('POST', '/api/staff/bootstrap', { name: 'X', email: 'x@shop.test', password: 'xxxxxxxx1' })).status).toBe(409);
  });

  test('each role sees only its own surface', async () => {
    expect((await call('GET', '/api/orders')).status).toBe(401);
    expect((await call('GET', '/api/orders', null, 'maya')).status).toBe(403);
    expect((await call('GET', '/api/analytics', null, 'barista')).status).toBe(403);
    expect((await call('GET', '/api/analytics/trends', null, 'barista')).status).toBe(403);
    expect((await call('GET', '/api/analytics', null, 'owner')).status).toBe(200);
    expect((await call('POST', '/api/promos', { title: 'x', percentOff: 10, validDays: 3 }, 'barista')).status).toBe(403);
  });

  test('a promo is invisible until the owner sends it, then reaches inbox and offers', async () => {
    const made = await call('POST', '/api/promos', { title: 'Spring 20', percentOff: 20, validDays: 7 }, 'owner');
    promo = made.body.promo.id;
    expect(made.body.promo.state).toBe('draft');
    expect((await call('GET', '/api/me/offers', null, 'maya')).body.offers).toHaveLength(0);
    const sent = await call('POST', `/api/promos/${promo}/send`, null, 'owner');
    expect(sent.body).toMatchObject({ recipients: 2, inboxed: 2 });
    expect((await call('GET', '/api/me/offers', null, 'maya')).body.offers).toHaveLength(1);
    expect((await call('GET', '/api/me/inbox', null, 'maya')).body.unread).toBe(1);
  });

  test('an order is a cart: lines, quantities, a price, and a QR to bind it', async () => {
    const r = await call('POST', '/api/orders', { items: [espresso(2), { drink: 'Ceremonial Matcha' }], name: 'Tom' });
    expect(r.status).toBe(201);
    guestOrder = r.body.order;
    guestBind = r.body.bind;
    expect(guestOrder).toMatchObject({ itemCount: 3, priceCents: 2 * 300 + 520, chargeCents: 1120, cardId: null, boundTo: null });
    expect(guestBind.qrSvg).toContain('<svg');
    expect((await call('POST', '/api/orders', { items: [{ drink: 'Free Stuff' }] })).status).toBe(400);
    expect((await call('POST', '/api/orders', { items: [] })).status).toBe(400);
    expect((await call('POST', '/api/orders', { items: [espresso(11)] })).status).toBe(400);
    expect((await call('POST', '/api/orders', { items: [espresso(10), { drink: 'Ceremonial Matcha', qty: 3 }] })).status).toBe(400);
  });

  test('a guest cannot use an offer or a free coffee', async () => {
    expect((await call('POST', '/api/orders', { items: [espresso(1)], promoId: promo })).status).toBe(403);
    expect((await call('POST', '/api/orders', { items: [espresso(1)], freeCoffee: true })).status).toBe(403);
  });

  test('scanning the order QR binds it to the phone\'s account for stamps only; the last scan before payment wins, and "not you?" resets it', async () => {
    const peek = await call('GET', `/api/kiosk/pair/${guestBind.id}`);
    expect(peek.body).toMatchObject({ kind: 'order', status: 'pending', order: { orderNumber: guestOrder.orderNumber, chargeCents: 1120 } });
    expect(peek.body.order.summary).toBe('Double Espresso ×2, Ceremonial Matcha');
    expect((await call('POST', `/api/kiosk/pair/${guestBind.id}/approve`, { approve: true }, 'barista')).status).toBe(403);
    expect((await call('POST', `/api/kiosk/pair/${guestBind.id}/approve`, { approve: true }, 'eve')).body).toMatchObject({ kind: 'order', boundTo: 'Eve' });
    const status = (await call('GET', `/api/orders/${guestOrder.id}/status`)).body;
    expect(status).toMatchObject({ boundTo: 'Eve', approved: false, chargeCents: 1120 });

    // Eve was standing behind the real customer: the kiosk shows "Eve", the customer taps "not you?".
    const reset = await call('POST', `/api/kiosk/pair/${guestBind.id}/reset`);
    expect(reset.status).toBe(200);
    expect(reset.body.order).toMatchObject({ boundTo: null, cardId: null });
    expect((await call('GET', `/api/orders/${guestOrder.id}/status`)).body.boundTo).toBeNull();
    expect((await call('POST', `/api/kiosk/pair/${guestBind.id}/approve`, { approve: true }, 'eve')).status).toBe(410);
    guestBind = reset.body.bind;
    expect((await call('POST', `/api/kiosk/pair/${guestBind.id}/approve`, { approve: true }, 'maya')).body.boundTo).toBe('Maya');
    expect((await call('POST', `/api/kiosk/pair/${guestBind.id}/approve`, { approve: true }, 'eve')).status).toBe(410);
    expect((await call('GET', `/api/orders/${guestOrder.id}/status`)).body.boundTo).toBe('Maya');
    expect((await card('maya')).card.stamps).toBe(0);
  });

  test('stamps and offers count only when the purchase is approved, and the order locks', async () => {
    const r = await call('POST', '/api/orders', { items: [{ drink: 'Oat Flat White' }], promoId: promo }, 'maya');
    memberOrder = r.body.order;
    expect(memberOrder).toMatchObject({ boundTo: 'Maya', discountCents: 84, chargeCents: 336, purchaseApprovedAt: null });
    expect((await card('maya')).card.stamps).toBe(0);

    await advance(memberOrder);
    await advance(memberOrder);
    const done = await advance(memberOrder); // ready -> picked up approves the purchase first
    expect(done.body.order.status).toBe('picked_up');
    expect(done.body.order.purchaseApprovedAt).not.toBeNull();
    expect(done.body.card.stamps).toBe(1);
    expect((await call('GET', '/api/me/offers', null, 'maya')).body.offers).toHaveLength(0);

    // Approving again changes nothing, and a paid order can no longer be re-bound or released.
    expect((await call('POST', `/api/orders/${memberOrder.id}/approve`, {}, 'barista')).status).toBe(200);
    expect((await card('maya')).card.stamps).toBe(1);
    const lateBind = await call('POST', '/api/orders', { items: [espresso(1)] });
    await call('POST', `/api/orders/${lateBind.body.order.id}/approve`, {}, 'barista');
    expect((await call('POST', `/api/kiosk/pair/${lateBind.body.bind.id}/approve`, { approve: true }, 'maya')).status).toBe(409);
    expect((await call('POST', `/api/kiosk/pair/${lateBind.body.bind.id}/reset`)).status).toBe(409);
    expect((await card('maya')).card.stamps).toBe(1);
  });

  test('a customer can pay up front: approval before handover credits once', async () => {
    await call('POST', `/api/orders/${guestOrder.id}/approve`, {}, 'barista'); // Maya's bound guest order
    expect((await card('maya')).card.stamps).toBe(2);
    for (let i = 0; i < 3; i++) await advance(guestOrder);
    expect((await card('maya')).card.stamps).toBe(2);
    expect((await call('POST', `/api/orders/${guestOrder.id}/approve`, {}, 'maya')).status).toBe(403);
  });

  test('eight stamps unlock a free coffee that a signed-in customer takes at the kiosk, once', async () => {
    for (let i = 0; i < 6; i++) {
      const o = (await call('POST', '/api/orders', { items: [espresso(1)] }, 'maya')).body.order;
      await call('POST', `/api/orders/${o.id}/approve`, {}, 'barista');
    }
    const full = await card('maya');
    expect(full.vouchers.filter((v) => !v.redeemed)).toHaveLength(1);
    expect(full.card.stamps).toBe(0);

    const free = await call('POST', '/api/orders', { items: [espresso(1)], freeCoffee: true }, 'maya');
    expect(free.body.order).toMatchObject({ freeCoffee: true, discountCents: 300, chargeCents: 0 });
    expect((await call('POST', '/api/orders', { items: [espresso(1)], freeCoffee: true, promoId: promo }, 'maya')).status).toBe(400);
    const paid = await call('POST', `/api/orders/${free.body.order.id}/approve`, {}, 'barista');
    expect(paid.body.card.freeCoffeesRedeemed).toBe(1);
    expect(paid.body.card.stamps, 'a free coffee is not a purchase').toBe(0);
    expect((await call('POST', '/api/orders', { items: [espresso(1)], freeCoffee: true }, 'maya')).status).toBe(409);
  });

  test('the owner sees top drinks tallied from the orders (kv-analytics cannot break down by property)', async () => {
    const top = (await call('GET', '/api/analytics', null, 'owner')).body.topDrinks;
    expect(top[0]).toEqual({ drink: 'Double Espresso', count: expect.any(Number) });
    expect(top.find((d) => d.drink === 'Ceremonial Matcha').count).toBe(1);
  });

  test('the owner shapes the menu: seasonal coffees come and go by date, hidden ones vanish, old orders keep their price', async () => {
    const menu = async () => (await call('GET', '/api/menu')).body.drinks.map((d) => d.name);
    expect(await menu()).toEqual(['Oat Flat White', 'Double Espresso', 'Iced Caramel Latte', 'Pour-Over Single Origin', 'Ceremonial Matcha']);
    expect((await call('POST', '/api/menu', { name: 'X', priceCents: 400 }, 'barista')).status).toBe(403);
    expect((await call('POST', '/api/menu', { name: 'X', priceCents: 400 }, 'maya')).status).toBe(403);
    expect((await call('GET', '/api/menu/all', null, 'barista')).status).toBe(403);

    const add = (body) => call('POST', '/api/menu', body, 'owner');
    const pumpkin = await add({ name: 'Pumpkin Spice Latte', description: 'Autumn in a cup', priceCents: 540, category: 'Seasonal', seasonal: true, from: shopDay(-5), to: shopDay(30) });
    expect(pumpkin.status).toBe(201);
    expect(pumpkin.body.item).toMatchObject({ state: 'in-season', category: 'Seasonal', seasonal: true });
    const ginger = (await add({ name: 'Gingerbread Latte', priceCents: 560, category: 'Seasonal', seasonal: true, from: shopDay(10), to: shopDay(40) })).body.item;
    const iced = (await add({ name: 'Summer Cold Brew', priceCents: 480, category: 'Cold', seasonal: true, from: shopDay(-90), to: shopDay(-30) })).body.item;
    expect([ginger.state, iced.state]).toEqual(['upcoming', 'ended']);
    const cortado = (await add({ name: 'Cortado', priceCents: 350 })).body.item;
    expect(cortado).toMatchObject({ state: 'active', category: 'Coffee', seasonal: false });

    expect(await menu()).toEqual(expect.arrayContaining(['Pumpkin Spice Latte', 'Cortado']));
    expect(await menu()).not.toEqual(expect.arrayContaining(['Gingerbread Latte']));
    expect(await menu()).not.toEqual(expect.arrayContaining(['Summer Cold Brew']));
    const all = (await call('GET', '/api/menu/all', null, 'owner')).body.items;
    expect(all.map((i) => i.name)).toEqual(expect.arrayContaining(['Gingerbread Latte', 'Summer Cold Brew']));
    expect((await call('GET', '/api/menu')).body.drinks.find((d) => d.name === 'Pumpkin Spice Latte')).toMatchObject({ seasonal: true, until: shopDay(30), category: 'Seasonal' });

    // Validation and names.
    expect((await add({ name: 'pumpkin spice latte', priceCents: 500 })).status).toBe(409);
    expect((await add({ name: 'Free', priceCents: 0 })).status).toBe(400);
    expect((await add({ name: 'Bad dates', priceCents: 500, seasonal: true, from: '2026-02-30' })).status).toBe(400);
    expect((await add({ name: 'Backwards', priceCents: 500, seasonal: true, from: shopDay(5), to: shopDay(1) })).status).toBe(400);
    const stray = await add({ name: 'Dates but not seasonal', priceCents: 500, from: shopDay(1) });
    expect(stray.body.item, 'un-ticking "seasonal" drops the dates rather than failing').toMatchObject({ seasonal: false, from: null, state: 'active' });
    await call('POST', `/api/menu/${stray.body.item.id}/delete`, {}, 'owner');

    // Ordering follows the menu.
    expect((await call('POST', '/api/orders', { items: [{ drink: 'Gingerbread Latte' }] })).status).toBe(400);
    expect((await call('POST', '/api/orders', { items: [{ drink: 'Summer Cold Brew' }] })).status).toBe(400);
    const first = await call('POST', '/api/orders', { items: [{ drink: 'Pumpkin Spice Latte', qty: 2 }] });
    expect(first.body.order).toMatchObject({ priceCents: 1080, itemCount: 2 });

    // Editing a price changes new orders only.
    const edited = await call('POST', `/api/menu/${pumpkin.body.item.id}`, { priceCents: 600 }, 'owner');
    expect(edited.body.item.priceCents).toBe(600);
    expect((await call('POST', '/api/orders', { items: [{ drink: 'Pumpkin Spice Latte' }] })).body.order.priceCents).toBe(600);
    expect((await call('GET', `/api/orders/${first.body.order.id}/status`)).body.chargeCents).toBe(1080);

    // Hiding and showing; bringing a season forward; clearing the dates.
    await call('POST', `/api/menu/${cortado.id}`, { active: false }, 'owner');
    expect(await menu()).not.toEqual(expect.arrayContaining(['Cortado']));
    expect((await call('POST', '/api/orders', { items: [{ drink: 'Cortado' }] })).status).toBe(400);
    await call('POST', `/api/menu/${cortado.id}`, { active: true }, 'owner');
    expect(await menu()).toEqual(expect.arrayContaining(['Cortado']));
    await call('POST', `/api/menu/${ginger.id}`, { from: shopDay(-1) }, 'owner');
    expect(await menu()).toEqual(expect.arrayContaining(['Gingerbread Latte']));
    const open = (await call('POST', `/api/menu/${iced.id}`, { to: '' }, 'owner')).body.item;
    expect(open).toMatchObject({ state: 'in-season', to: null });
    expect((await call('POST', `/api/menu/${iced.id}`, { seasonal: false }, 'owner')).body.item).toMatchObject({ state: 'active', from: null, to: null });
    expect((await call('POST', `/api/menu/${cortado.id}`, { name: 'Pumpkin Spice Latte' }, 'owner')).status).toBe(409);
    expect((await call('POST', '/api/menu/nope', { priceCents: 500 }, 'owner')).status).toBe(404);

    // Deleting removes it from the menu; the order already placed stays.
    expect((await call('POST', `/api/menu/${pumpkin.body.item.id}/delete`, {}, 'barista')).status).toBe(403);
    expect((await call('POST', `/api/menu/${pumpkin.body.item.id}/delete`, {}, 'owner')).status).toBe(200);
    expect(await menu()).not.toEqual(expect.arrayContaining(['Pumpkin Spice Latte']));
    expect((await call('POST', '/api/orders', { items: [{ drink: 'Pumpkin Spice Latte' }] })).status).toBe(400);
    expect((await call('GET', `/api/orders/${first.body.order.id}/status`)).status).toBe(200);
    expect((await call('POST', `/api/menu/${pumpkin.body.item.id}/delete`, {}, 'owner')).status).toBe(404);
  });

  test('trends: real orders answer today, demo history fills the weeks, filters narrow it', async () => {
    const today = (await call('GET', '/api/analytics/trends?days=1', null, 'owner')).body;
    expect(today.summary.orders).toBeGreaterThan(5);
    expect(today.byDay).toHaveLength(1);

    const demo = await call('POST', '/api/owner/demo-data', { days: 14 }, 'owner');
    expect(demo.body.orders).toBeGreaterThan(300);
    expect((await call('POST', '/api/owner/demo-data', { days: 14 }, 'owner')).status).toBe(409);
    expect((await call('POST', '/api/owner/demo-data', { days: 14 }, 'barista')).status).toBe(403);

    const all = (await call('GET', '/api/analytics/trends?days=14', null, 'owner')).body;
    expect(all.byDay).toHaveLength(14);
    expect(all.byHour.map((b) => b.hour)).toEqual(expect.arrayContaining([7, 8, 12, 17]));
    expect(all.byHour.reduce((n, b) => n + b.orders, 0)).toBe(all.summary.orders);
    expect(all.heatmap.weekdays).toHaveLength(7);
    expect(all.heatmap.cells.flat().reduce((a, b) => a + b, 0)).toBe(all.summary.orders);
    const rush = all.byHour.find((b) => b.hour === all.summary.peakHour);
    expect(rush.orders).toBe(Math.max(...all.byHour.map((b) => b.orders)));
    expect([8, 9, 12, 13]).toContain(all.summary.peakHour);
    expect(all.itemsPerOrder.length).toBeGreaterThanOrEqual(3);
    expect(all.summary.avgCoffeesPerOrder).toBeGreaterThan(1);

    const matcha = (await call('GET', '/api/analytics/trends?days=14&drink=Ceremonial%20Matcha', null, 'owner')).body;
    expect(matcha.summary.orders).toBeLessThan(all.summary.orders);
    expect(matcha.filters.drink).toBe('Ceremonial Matcha');
    const big = (await call('GET', '/api/analytics/trends?days=14&items=3%2B', null, 'owner')).body;
    expect(big.summary.orders).toBeLessThan(all.summary.orders);
    expect(big.itemsPerOrder.filter((b) => b.items < 3 && b.orders > 0)).toHaveLength(0);
    const members = (await call('GET', '/api/analytics/trends?days=14&who=member', null, 'owner')).body;
    const guests = (await call('GET', '/api/analytics/trends?days=14&who=guest', null, 'owner')).body;
    expect(members.summary.orders + guests.summary.orders).toBe(all.summary.orders);
    expect(members.summary.memberShare).toBe(1);
    const pumpkin = (await call('GET', '/api/analytics/trends?days=14&drink=Pumpkin%20Spice%20Latte', null, 'owner')).body;
    expect(pumpkin.summary.coffees, 'a drink deleted from the menu still counts in the history').toBe(3);
    expect((await call('GET', '/api/analytics/trends?days=14&drink=Nope', null, 'owner')).body.summary.orders).toBe(0);
  });

  test('the kiosk signs in through the shop QR, once, and only for a customer who says it was them', async () => {
    const pair = await call('POST', '/api/kiosk/pair', { origin: BASE });
    expect(pair.body.qrSvg).toContain('<svg');
    expect(pair.body.phoneUrl).toBe(`${BASE}/m/${pair.body.id}`);
    const poll = () => call('GET', `/api/kiosk/pair/${pair.body.id}`);
    expect((await poll()).body).toMatchObject({ status: 'pending', kind: 'signin' });
    expect((await call('POST', `/api/kiosk/pair/${pair.body.id}/approve`, { approve: true }, 'barista')).status).toBe(403);
    expect((await call('POST', `/api/kiosk/pair/${pair.body.id}/approve`, { approve: true }, 'maya')).status).toBe(200);
    const taken = await poll();
    expect(taken.body).toMatchObject({ status: 'approved', name: 'Maya' });
    tokens.kiosk = taken.body.access_token;
    expect((await call('GET', '/api/me', null, 'kiosk')).body.name).toBe('Maya');
    expect((await poll()).body.access_token).toBeUndefined();
  });

  test('the surfaces are served', async ({ request }) => {
    for (const path of ['/', '/barista', '/owner', '/m/anything']) {
      expect((await request.get(BASE + path)).status()).toBe(200);
    }
  });
});
