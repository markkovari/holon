// Seeds a fresh coffee-stamp shop over its API: an owner, a barista, five members with some
// paid order history, and a fortnight of demo orders for the owner's trends. Used by the recorders; run against a host with no state.
export const BASE = process.env.COFFEE_URL || "http://127.0.0.1:3092";

export const call = async (method, path, body, token, base = BASE) => {
  const r = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
export const login = async (email, password, base = BASE) =>
  (await call("POST", "/api/login", { email, password }, null, base)).data.access_token;

export const OWNER = { name: "Olga", email: "owner@shop.test", password: "ownerpass1" };
export const BARISTA = { name: "Marco", email: "marco@shop.test", password: "baristapw1" };
export const MEMBER_PASSWORD = "coffeepass1";

export async function seed(base = BASE) {
  await call("POST", "/api/staff/bootstrap", OWNER, null, base);
  const owner = await login(OWNER.email, OWNER.password, base);
  await call("POST", "/api/staff", { ...BARISTA, role: "barista" }, owner, base);
  const barista = await login(BARISTA.email, BARISTA.password, base);

  // A menu the owner has made their own: an autumn special in season, a winter one about to start,
  // and a house coffee. (The shop runs on UTC+1, see apps/coffee-stamp.toml.)
  const day = (plus) => new Date(Date.now() + 3600e3 + plus * 86400e3).toISOString().slice(0, 10);
  for (const item of [
    { name: "Pumpkin Spice Latte", description: "Autumn in a cup", priceCents: 540, category: "Seasonal", seasonal: true, from: day(-20), to: day(2) },
    { name: "Gingerbread Latte", description: "Warm spices, oat milk", priceCents: 560, category: "Seasonal", seasonal: true, from: day(2), to: day(40) },
    { name: "Cortado", description: "Equal parts espresso and milk", priceCents: 350, category: "Espresso" },
  ]) await call("POST", "/api/menu", item, owner, base);

  const members = {};
  for (const name of ["Maya", "Noah", "Lena", "Sam", "Eve"]) {
    const email = `${name.toLowerCase()}@coffee.test`;
    await call("POST", "/api/register", { name, email, password: MEMBER_PASSWORD }, null, base);
    members[name] = await login(email, MEMBER_PASSWORD, base);
  }

  // A paid order: placed as the member, brewed, handed over (which approves the purchase).
  const paid = async (who, ...drinks) => {
    const items = drinks.map((drink) => (typeof drink === "string" ? { drink } : drink));
    const { order } = (await call("POST", "/api/orders", { items }, members[who], base)).data;
    for (let i = 0; i < 3; i++) await call("POST", `/api/orders/${order.id}/advance`, {}, barista, base);
  };
  await paid("Maya", "Ceremonial Matcha");
  await paid("Maya", "Iced Caramel Latte", "Double Espresso");
  await paid("Maya", { drink: "Oat Flat White", mods: ["Oat milk"], qty: 2 });
  await paid("Maya", "Double Espresso");
  for (const [who, ...drinks] of [["Noah", "Double Espresso"], ["Lena", "Oat Flat White"], ["Sam", "Iced Caramel Latte"], ["Noah", "Oat Flat White", "Ceremonial Matcha"], ["Lena", "Ceremonial Matcha"]]) {
    await paid(who, ...drinks);
  }
  // A fortnight of history for the owner's trends (the shop must run with demo-data = "on").
  await call("POST", "/api/owner/demo-data", { days: 14 }, owner, base);
  return { owner, barista, members };
}
