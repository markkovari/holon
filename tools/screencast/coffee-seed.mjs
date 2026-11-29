// Seeds a fresh coffee-stamp shop over its API: an owner, a barista, five members with some
// confirmed order history. Used by the recorders; run against a host with no state.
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

  const members = {};
  for (const name of ["Maya", "Noah", "Lena", "Sam", "Eve"]) {
    const email = `${name.toLowerCase()}@coffee.test`;
    await call("POST", "/api/register", { name, email, password: MEMBER_PASSWORD }, null, base);
    members[name] = await login(email, MEMBER_PASSWORD, base);
  }

  // A confirmed order: placed as the member, brewed, confirmed by the barista, handed over.
  const confirmed = async (who, drink, mods = []) => {
    const { order } = (await call("POST", "/api/orders", { drink, size: "Regular", mods }, members[who], base)).data;
    for (let i = 0; i < 2; i++) await call("POST", `/api/orders/${order.id}/advance`, {}, barista, base);
    await call("POST", `/api/orders/${order.id}/confirm`, { confirm: true }, barista, base);
    await call("POST", `/api/orders/${order.id}/advance`, {}, barista, base);
  };
  for (const d of ["Ceremonial Matcha", "Iced Caramel Latte", "Double Espresso"]) await confirmed("Maya", d);
  await confirmed("Maya", "Oat Flat White", ["Oat milk"]);
  for (const [who, drink] of [["Noah", "Double Espresso"], ["Lena", "Oat Flat White"], ["Sam", "Iced Caramel Latte"], ["Noah", "Oat Flat White"], ["Lena", "Ceremonial Matcha"]]) {
    await confirmed(who, drink);
  }
  return { owner, barista, members };
}
