// coffee-stamp over HTTP: roles, the barista handshake, and the kiosk QR sign-in.
// Needs a fresh shop:  rm -rf target/state/coffee-stamp; cargo xtask host coffee-stamp   (COFFEE_URL to override)
const { test, expect } = require('@playwright/test');

const BASE = process.env.COFFEE_URL || 'http://127.0.0.1:3092';
const tokens = {};
let promo, memberOrder, guestOrder;

const api = (request) => async (method, path, data, who) => {
  const res = await request.fetch(BASE + path, {
    method,
    data,
    headers: who ? { authorization: `Bearer ${tokens[who]}` } : {},
  });
  return { status: res.status(), body: await res.json().catch(() => ({})) };
};

test.describe.serial('coffee-stamp', () => {
  let call;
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

  test('guests order freely but cannot use offers or collect stamps by themselves', async () => {
    const guest = await call('POST', '/api/orders', { drink: 'Double Espresso', name: 'Tom' });
    expect(guest.body.order).toMatchObject({ claimStatus: 'none', cardId: null });
    guestOrder = guest.body.order;
    expect((await call('POST', '/api/orders', { drink: 'Double Espresso', promoId: promo })).status).toBe(403);
    expect((await call('POST', '/api/orders', { drink: 'Free Stuff' })).status).toBe(400);
  });

  test('a member order only requests the claim: no stamp, discount shown', async () => {
    const r = await call('POST', '/api/orders', { drink: 'Oat Flat White', promoId: promo }, 'maya');
    memberOrder = r.body.order;
    expect(memberOrder).toMatchObject({ claimStatus: 'requested', discountCents: 84, chargeCents: 336 });
    expect((await call('GET', '/api/me/card', null, 'maya')).body.card.stamps).toBe(0);
  });

  test('handover is blocked until the barista decides, and only staff can decide', async () => {
    const advance = (o) => call('POST', `/api/orders/${o.id}/advance`, {}, 'barista');
    await advance(memberOrder);
    await advance(memberOrder);
    const blocked = await advance(memberOrder);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toBe('claim_pending');
    expect((await call('POST', `/api/orders/${memberOrder.id}/confirm`, { confirm: true }, 'maya')).status).toBe(403);
    expect((await call('POST', `/api/me/orders/${memberOrder.orderNumber}/claim`, null, 'eve')).status).toBe(409);

    const ok = await call('POST', `/api/orders/${memberOrder.id}/confirm`, { confirm: true }, 'barista');
    expect(ok.body.order.claimStatus).toBe('confirmed');
    expect(ok.body.card.stamps).toBe(1);
    expect((await call('GET', '/api/me/offers', null, 'maya')).body.offers).toHaveLength(0);
    expect((await advance(memberOrder)).body.order.status).toBe('picked_up');
  });

  test('a rejected claim costs the discount and the stamp, and cannot be retried', async () => {
    const claim = await call('POST', `/api/me/orders/${guestOrder.orderNumber}/claim`, null, 'eve');
    expect(claim.body.order.claimStatus).toBe('requested');
    for (let i = 0; i < 2; i++) await call('POST', `/api/orders/${guestOrder.id}/advance`, {}, 'barista');
    const no = await call('POST', `/api/orders/${guestOrder.id}/confirm`, { confirm: false }, 'barista');
    expect(no.body.order).toMatchObject({ claimStatus: 'rejected', chargeCents: 300 });
    expect((await call('GET', '/api/me/card', null, 'eve')).body.card.stamps).toBe(0);
    expect((await call('POST', `/api/me/orders/${guestOrder.orderNumber}/claim`, null, 'maya')).status).toBe(409);
  });

  test('the kiosk signs in through the shop QR, once, and only for a customer who says it was them', async () => {
    const pair = await call('POST', '/api/kiosk/pair', { origin: BASE });
    expect(pair.body.qrSvg).toContain('<svg');
    expect(pair.body.phoneUrl).toBe(`${BASE}/m/${pair.body.id}`);
    const poll = () => call('GET', `/api/kiosk/pair/${pair.body.id}`);
    expect((await poll()).body.status).toBe('pending');
    expect((await call('POST', `/api/kiosk/pair/${pair.body.id}/approve`, { approve: true }, 'barista')).status).toBe(403);
    expect((await call('POST', `/api/kiosk/pair/${pair.body.id}/approve`, { approve: true }, 'maya')).status).toBe(200);
    const taken = await poll();
    expect(taken.body).toMatchObject({ status: 'approved', name: 'Maya' });
    tokens.kiosk = taken.body.access_token;
    expect((await call('GET', '/api/me', null, 'kiosk')).body.name).toBe('Maya');
    expect((await poll()).body.access_token).toBeUndefined();
  });

  test('the three surfaces are served', async ({ request }) => {
    for (const path of ['/', '/barista', '/owner', '/m/anything']) {
      expect((await request.get(BASE + path)).status()).toBe(200);
    }
  });
});
