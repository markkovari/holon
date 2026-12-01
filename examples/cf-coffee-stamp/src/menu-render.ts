export const MENU_TEMPLATE_VERSION = "v4-theme";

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
  return `€${(cents / 100).toFixed(2)}`;
}

function renderCoffeeCupSvg(drink: string): string {
  const n = drink.toLowerCase();
  const isIced = /iced|cold|tonic|frappe/.test(n);
  const isMatcha = /matcha|tea|chai/.test(n);
  const isEspresso = /espresso|cortado|macchiato|ristretto/.test(n);
  const isFilter = /pour|filter|drip|americano/.test(n);

  if (isIced) {
    return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true" class="cup">
      <path d="M38 6l4-2-4 18" stroke="#92400e" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M18 22h28l-4 34a4 4 0 0 1-4 3H26a4 4 0 0 1-4-3l-4-34Z" fill="#fde68a" stroke="#78350f" stroke-width="2.5" stroke-linejoin="round" />
      <path d="M20 34h24l-2.5 22a3 3 0 0 1-3 2.5h-13a3 3 0 0 1-3-2.5L20 34Z" fill="#b45309" opacity="0.88" />
      <rect x="24" y="26" width="7" height="7" rx="1.5" fill="#fff" opacity="0.85" transform="rotate(-8 24 26)" />
      <rect x="34" y="28" width="7" height="7" rx="1.5" fill="#fff" opacity="0.85" transform="rotate(10 34 28)" />
      <path d="M15 22h34a2 2 0 0 0 0-4H15a2 2 0 0 0 0 4Z" fill="#fff" stroke="#78350f" stroke-width="2.4" />
    </svg>`;
  }

  if (isMatcha) {
    return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true" class="cup">
      <path d="M24 14c0-3 2-5 2-7M34 13c0-3 2-5 2-7" stroke="#65a30d" stroke-width="2.4" stroke-linecap="round" opacity="0.7" />
      <path d="M14 22h30v20a14 14 0 0 1-14 14h-2a14 14 0 0 1-14-14V22Z" fill="#ecfccb" stroke="#3f6212" stroke-width="2.5" />
      <path d="M16 25h26v16a12 12 0 0 1-12 12h-2a12 12 0 0 1-12-12V25Z" fill="#65a30d" />
      <ellipse cx="29" cy="25" rx="13" ry="3.5" fill="#bef264" />
      <path d="M44 26h4a6 6 0 0 1 0 12h-4" stroke="#3f6212" stroke-width="2.8" stroke-linecap="round" />
      <ellipse cx="29" cy="57" rx="18" ry="3" fill="#d9f99d" stroke="#3f6212" stroke-width="2" />
    </svg>`;
  }

  if (isEspresso) {
    return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true" class="cup">
      <path d="M25 18c0-3 2-5 2-7M35 17c0-3 2-5 2-7" stroke="#92400e" stroke-width="2.4" stroke-linecap="round" opacity="0.65" />
      <path d="M16 26h28v15a13 13 0 0 1-13 13h-2a13 13 0 0 1-13-13V26Z" fill="#fffbeb" stroke="#451a03" stroke-width="2.5" />
      <path d="M18 30h24v11a11 11 0 0 1-11 11h-2a11 11 0 0 1-11-11V30Z" fill="#451a03" />
      <ellipse cx="30" cy="30" rx="12" ry="3.2" fill="#d97706" />
      <path d="M44 30h4a5.5 5.5 0 0 1 0 11h-4" stroke="#451a03" stroke-width="2.8" stroke-linecap="round" />
      <ellipse cx="30" cy="56" rx="19" ry="3" fill="#fef3c7" stroke="#451a03" stroke-width="2" />
    </svg>`;
  }

  if (isFilter) {
    return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true" class="cup">
      <path d="M26 12c0-3 2-5 2-7M36 12c0-3 2-5 2-7" stroke="#b45309" stroke-width="2.4" stroke-linecap="round" opacity="0.65" />
      <path d="M20 20h24l4 31a5 5 0 0 1-5 5H21a5 5 0 0 1-5-5l4-31Z" fill="#fef3c7" stroke="#78350f" stroke-width="2.5" stroke-linejoin="round" />
      <path d="M18 35h28l2 16a4 4 0 0 1-4 4H20a4 4 0 0 1-4-4l2-16Z" fill="#92400e" />
      <ellipse cx="32" cy="35" rx="14" ry="3" fill="#d97706" />
      <path d="M44 25h5a6 6 0 0 1 0 12h-3" stroke="#78350f" stroke-width="2.6" stroke-linecap="round" />
    </svg>`;
  }

  return `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true" class="cup">
    <path d="M25 13c0-3 2-5 2-7M35 12c0-3 2-5 2-7" stroke="#92400e" stroke-width="2.4" stroke-linecap="round" opacity="0.65" />
    <path d="M14 21h30v21a14 14 0 0 1-14 14h-2a14 14 0 0 1-14-14V21Z" fill="#fff7ed" stroke="#78350f" stroke-width="2.5" />
    <path d="M16 26h26v16a12 12 0 0 1-12 12h-2a12 12 0 0 1-12-12V26Z" fill="#b45309" />
    <ellipse cx="29" cy="25" rx="13" ry="4" fill="#fde68a" />
    <path d="M29 27c-2.5-1.6-4-3.2-2.2-4.3 1.1-.7 2.2.3 2.2 1.1 0-.8 1.1-1.8 2.2-1.1 1.8 1.1.3 2.7-2.2 4.3Z" fill="#fff" />
    <path d="M44 25h4.5a6.5 6.5 0 0 1 0 13H44" stroke="#78350f" stroke-width="2.8" stroke-linecap="round" />
    <ellipse cx="29" cy="57" rx="19" ry="3" fill="#fed7aa" stroke="#78350f" stroke-width="2" />
  </svg>`;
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
              <div class="cup-wrap">${renderCoffeeCupSvg(d.name)}</div>
              <div class="info">
                <div class="top">
                  <span class="name">${esc(d.name)}${
                    d.seasonal
                      ? ` <span class="badge">🍂 Seasonal${d.until ? ` · until ${esc(d.until)}` : ""}</span>`
                      : ""
                  }</span>
                  <span class="price">${money(d.priceCents)}</span>
                </div>
                ${d.description ? `<p class="desc">${esc(d.description)}</p>` : ""}
              </div>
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
<!-- menu-template:${MENU_TEMPLATE_VERSION} -->
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${esc(title)}</title>
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(desc)}" />
  <meta property="og:type" content="website" />
  <link rel="canonical" href="/menu/${esc(slug)}.html" />
  <script>
    (function () {
      try {
        var m = localStorage.getItem("coffee_theme") || "system";
        var dark = m === "dark" || (m !== "light" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
        document.documentElement.classList.toggle("dark", dark);
        document.documentElement.style.colorScheme = dark ? "dark" : "light";
      } catch (e) {}
    })();
  </script>
  <style>
    :root {
      font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
      --bg: #faf7f2;
      --fg: #1c1917;
      --card: #ffffff;
      --border: #e7e5e4;
      --divider: #f2eee8;
      --muted: #78716c;
      --desc: #57534e;
      --price: #78350f;
      --cup-bg: #faf5ec;
      --cup-border: #efe7da;
      --badge-bg: #fef3c7;
      --badge-fg: #92400e;
      color: var(--fg);
      background: var(--bg);
    }
    html.dark {
      --bg: #171311;
      --fg: #f5efe6;
      --card: #221c18;
      --border: #3a3029;
      --divider: #312822;
      --muted: #b0a396;
      --desc: #cfc4b8;
      --price: #f5b96b;
      --cup-bg: #2c241f;
      --cup-border: #3f342c;
      --badge-bg: rgba(245, 158, 11, 0.2);
      --badge-fg: #fde68a;
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 24px 16px 48px; background: var(--bg); color: var(--fg); }
    .wrap { max-width: 720px; margin: 0 auto; }
    header { background: linear-gradient(135deg, #26140d 0%, #3c2014 55%, #57301e 100%); color: #fffbeb; border-radius: 22px; padding: 26px 24px; margin-bottom: 18px; box-shadow: 0 10px 28px rgba(38,20,13,.16); }
    .eyebrow { display: inline-block; background: rgba(251,191,36,.18); color: #fde68a; font-size: 0.72rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase; padding: 4px 10px; border-radius: 999px; margin-bottom: 10px; }
    h1 { margin: 0 0 8px; font-size: 1.85rem; letter-spacing: -0.025em; color: #fff; }
    .meta { color: rgba(254,243,199,.82); font-size: 0.92rem; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; align-items: center; }
    .nav { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .cta { display: inline-block; background: #fff; color: #26140d; text-decoration: none; padding: 8px 15px; border-radius: 999px; font-size: 0.86rem; font-weight: 700; }
    .cta.ghost { background: rgba(255,255,255,.14); color: #fff; border: 1px solid rgba(255,255,255,.25); }
    .theme-pill { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border-radius: 999px; background: rgba(255,255,255,.12); border: 1px solid rgba(255,255,255,.22); }
    .theme-pill button { border: 0; background: transparent; color: rgba(254,243,199,.8); width: 28px; height: 28px; border-radius: 999px; cursor: pointer; font-size: 13px; display: grid; place-items: center; }
    .theme-pill button.active { background: #fff; color: #1c1917; }
    .cat { background: var(--card); border: 1px solid var(--border); border-radius: 18px; padding: 20px 22px; margin-bottom: 14px; box-shadow: 0 1px 3px rgba(0,0,0,.04); }
    h2 { margin: 0 0 14px; font-size: 0.8rem; font-weight: 800; text-transform: uppercase; letter-spacing: 0.09em; color: var(--muted); }
    .item { display: flex; align-items: center; gap: 14px; padding: 12px 0; border-top: 1px solid var(--divider); }
    .item:first-child { border-top: 0; padding-top: 0; }
    .item:last-child { padding-bottom: 0; }
    .cup-wrap { width: 58px; height: 58px; flex-shrink: 0; border-radius: 14px; background: var(--cup-bg); border: 1px solid var(--cup-border); display: grid; place-items: center; }
    .cup { width: 46px; height: 46px; display: block; }
    .info { flex: 1; min-width: 0; }
    .top { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
    .name { font-weight: 700; font-size: 1.04rem; color: var(--fg); }
    .price { font-weight: 800; font-size: 1rem; color: var(--price); font-variant-numeric: tabular-nums; flex-shrink: 0; }
    .desc { margin: 4px 0 0; color: var(--desc); font-size: 0.88rem; line-height: 1.4; }
    .badge { font-size: 0.72rem; background: var(--badge-bg); color: var(--badge-fg); padding: 2px 8px; border-radius: 999px; font-weight: 600; vertical-align: middle; margin-left: 6px; }
    .extras { background: var(--card); border: 1px solid var(--border); border-radius: 18px; padding: 16px 22px; font-size: 0.88rem; color: var(--desc); display: grid; gap: 6px; }
    footer { text-align: center; color: var(--muted); font-size: 0.8rem; margin-top: 20px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <span class="eyebrow">Today's Menu</span>
      <h1>${esc(shopName)}</h1>
      <div class="meta">
        <span>Open ${esc(hours.open)}:00–${esc(hours.close)}:00 · ${menu.drinks.length} drinks</span>
        <span class="nav">
          <span class="theme-pill" role="group" aria-label="Color theme">
            <button type="button" data-theme="light" title="Light mode" aria-label="Light mode">☀️</button>
            <button type="button" data-theme="system" title="System theme" aria-label="System theme">💻</button>
            <button type="button" data-theme="dark" title="Dark mode" aria-label="Dark mode">🌙</button>
          </span>
          <a class="cta ghost" href="/">Find Cafés</a>
          <a class="cta" href="/me">My Passport</a>
        </span>
      </div>
    </header>
    ${sections || '<div class="cat"><p class="desc">No drinks on today\'s menu.</p></div>'}
    ${extras ? `<div class="extras">${extras}</div>` : ""}
    <footer>Static menu snapshot · Updated ${esc(updatedAtIso)}</footer>
  </div>
  <script>
    (function () {
      var mq = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)");
      function apply(mode) {
        var dark = mode === "dark" || (mode !== "light" && mq && mq.matches);
        document.documentElement.classList.toggle("dark", dark);
        document.documentElement.style.colorScheme = dark ? "dark" : "light";
        document.querySelectorAll("[data-theme]").forEach(function (b) {
          b.classList.toggle("active", b.getAttribute("data-theme") === mode);
        });
      }
      function current() {
        try { var v = localStorage.getItem("coffee_theme"); return v === "light" || v === "dark" ? v : "system"; } catch (e) { return "system"; }
      }
      document.querySelectorAll("[data-theme]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var mode = btn.getAttribute("data-theme") || "system";
          try { if (mode === "system") localStorage.removeItem("coffee_theme"); else localStorage.setItem("coffee_theme", mode); } catch (e) {}
          apply(mode);
        });
      });
      if (mq && mq.addEventListener) mq.addEventListener("change", function () { if (current() === "system") apply("system"); });
      apply(current());
    })();
  </script>
</body>
</html>`;
}
