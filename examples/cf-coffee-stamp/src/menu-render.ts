export interface MenuDrink {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  category: string;
  seasonal: boolean;
  until: string | null;
}

export interface MenuPayload {
  drinks: MenuDrink[];
  sizes: Array<{ name: string; extraCents: number }>;
  mods: Array<{ name: string; extraCents: number }>;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function renderStaticMenuHtml(
  slug: string,
  shopName: string,
  hours: { open: string; close: string },
  menu: MenuPayload,
  updatedAtIso: string,
): string {
  const byCategory = new Map<string, MenuDrink[]>();
  for (const d of menu.drinks) {
    const cat = d.category || "Menu";
    const list = byCategory.get(cat) ?? [];
    list.push(d);
    byCategory.set(cat, list);
  }

  const sections = Array.from(byCategory.entries())
    .map(
      ([cat, items]) => `
      <section class="cat">
        <h2>${esc(cat)}</h2>
        <div class="list">
          ${items
            .map(
              (d) => `
            <div class="item">
              <div class="top">
                <span class="name">${esc(d.name)}${
                  d.seasonal
                    ? ` <span class="badge">🍂 Seasonal${d.until ? ` · until ${esc(d.until)}` : ""}</span>`
                    : ""
                }</span>
                <span class="price">${money(d.priceCents)}</span>
              </div>
              ${d.description ? `<p class="desc">${esc(d.description)}</p>` : ""}
            </div>`,
            )
            .join("")}
        </div>
      </section>`,
    )
    .join("");

  const extras = [
    menu.sizes.length
      ? `<div><strong>Sizes:</strong> ${menu.sizes
          .map((s) => `${esc(s.name)}${s.extraCents ? ` (+${money(s.extraCents)})` : ""}`)
          .join(" · ")}</div>`
      : "",
    menu.mods.length
      ? `<div><strong>Extras:</strong> ${menu.mods
          .map((m) => `${esc(m.name)}${m.extraCents ? ` (+${money(m.extraCents)})` : ""}`)
          .join(" · ")}</div>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  const title = `${shopName} — Menu`;
  const desc = `${menu.drinks.length} drinks available today · Open ${hours.open}:00–${hours.close}:00`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${esc(title)}</title>
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(desc)}" />
  <meta property="og:type" content="website" />
  <style>
    :root { font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; color: #1c1917; background: #f6f3ee; }
    body { margin: 0; padding: 28px 16px 48px; }
    .wrap { max-width: 680px; margin: 0 auto; }
    header { background: #fff; border: 1px solid #e7e5e4; border-radius: 16px; padding: 24px; margin-bottom: 18px; }
    h1 { margin: 0 0 6px; font-size: 1.7rem; letter-spacing: -0.02em; }
    .meta { color: #78716c; font-size: 0.92rem; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; align-items: center; }
    .cta { display: inline-block; background: #292524; color: #fff; text-decoration: none; padding: 9px 15px; border-radius: 999px; font-size: 0.88rem; font-weight: 600; }
    .cat { background: #fff; border: 1px solid #e7e5e4; border-radius: 16px; padding: 20px 24px; margin-bottom: 14px; }
    h2 { margin: 0 0 12px; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.08em; color: #78716c; }
    .item { padding: 11px 0; border-top: 1px solid #f2eee8; }
    .item:first-child { border-top: 0; padding-top: 0; }
    .item:last-child { padding-bottom: 0; }
    .top { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
    .name { font-weight: 600; font-size: 1.02rem; }
    .price { font-weight: 600; font-variant-numeric: tabular-nums; }
    .desc { margin: 4px 0 0; color: #57534e; font-size: 0.9rem; }
    .badge { font-size: 0.75rem; background: #fef3c7; color: #92400e; padding: 2px 8px; border-radius: 999px; font-weight: 500; vertical-align: middle; margin-left: 6px; }
    .extras { background: #fff; border: 1px solid #e7e5e4; border-radius: 16px; padding: 16px 24px; font-size: 0.88rem; color: #57534e; display: grid; gap: 6px; }
    footer { text-align: center; color: #a8a29e; font-size: 0.8rem; margin-top: 20px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>${esc(shopName)}</h1>
      <div class="meta">
        <span>Today's Menu · Open ${esc(hours.open)}:00–${esc(hours.close)}:00</span>
        <span style="display:flex;gap:8px;flex-wrap:wrap;">
          <a class="cta" style="background:#e7e5e4;color:#1c1917;" href="/">Find Cafés</a>
          <a class="cta" style="background:#e7e5e4;color:#1c1917;" href="/me">My Passport</a>
          <a class="cta" href="/t/${esc(slug)}/kiosk">Order at Kiosk →</a>
        </span>
      </div>
    </header>
    ${sections || '<div class="cat"><p class="desc">No drinks on today\'s menu.</p></div>'}
    ${extras ? `<div class="extras">${extras}</div>` : ""}
    <footer>Static menu snapshot · Updated ${esc(updatedAtIso)}</footer>
  </div>
</body>
</html>`;
}
