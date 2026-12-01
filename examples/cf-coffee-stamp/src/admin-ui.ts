export const ADMIN_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Coffee Platform — Superadmin</title>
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
      --bg: #f6f3ee;
      --fg: #1c1917;
      --sub: #78716c;
      --card: #ffffff;
      --border: #e7e5e4;
      --divider: #f0ece6;
      --input-bg: #ffffff;
      --input-border: #d6d3d1;
      --btn-bg: #292524;
      --btn-fg: #ffffff;
      --sec-bg: #e7e5e4;
      --sec-fg: #1c1917;
      --slug-bg: #f5f5f4;
      --slug-fg: #57534e;
      --kpi-bg: #faf8f5;
      --win-bg: #ecfdf5;
      --win-border: #a7f3d0;
      --win-fg: #065f46;
      --cost-bg: #fffbeb;
      --cost-border: #fde68a;
      --cost-fg: #92400e;
    }
    html.dark {
      --bg: #171311;
      --fg: #f5efe6;
      --sub: #b0a396;
      --card: #221c18;
      --border: #3a3029;
      --divider: #312822;
      --input-bg: #1b1613;
      --input-border: #473b33;
      --btn-bg: #e6a95c;
      --btn-fg: #1c140e;
      --sec-bg: #322923;
      --sec-fg: #f5efe6;
      --slug-bg: #2f2722;
      --slug-fg: #cfc4b8;
      --kpi-bg: #1c1714;
      --win-bg: rgba(16, 185, 129, 0.14);
      --win-border: rgba(16, 185, 129, 0.35);
      --win-fg: #6ee7b7;
      --cost-bg: rgba(245, 158, 11, 0.14);
      --cost-border: rgba(245, 158, 11, 0.35);
      --cost-fg: #fcd34d;
    }
    body { margin: 0; background: var(--bg); color: var(--fg); }
    .wrap { max-width: 880px; margin: 40px auto; padding: 0 20px; }
    h1 { font-size: 1.6rem; margin: 0 0 6px; }
    .sub { color: var(--sub); margin: 0 0 24px; font-size: 0.95rem; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 20px; margin-bottom: 18px; box-shadow: 0 1px 3px rgba(0,0,0,.06); }
    .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
    input { padding: 9px 12px; border: 1px solid var(--input-border); border-radius: 8px; font-size: 0.95rem; background: var(--input-bg); color: var(--fg); }
    button { padding: 9px 14px; border: 0; border-radius: 8px; font-size: 0.9rem; font-weight: 600; cursor: pointer; background: var(--btn-bg); color: var(--btn-fg); }
    button.sec { background: var(--sec-bg); color: var(--sec-fg); }
    button.accent { background: #92400e; color: #fff; }
    .theme-pill { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border-radius: 999px; background: var(--sec-bg); border: 1px solid var(--border); }
    .theme-pill button { padding: 0; border: 0; background: transparent; color: var(--sub); width: 28px; height: 28px; border-radius: 999px; cursor: pointer; font-size: 13px; display: grid; place-items: center; }
    .theme-pill button.active { background: var(--card); color: var(--fg); box-shadow: 0 1px 2px rgba(0,0,0,.15); }
    .shop { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 14px 0; border-top: 1px solid var(--divider); flex-wrap: wrap; }
    .shop:first-child { border-top: 0; padding-top: 0; }
    .slug { font-family: ui-monospace, monospace; font-size: 0.82rem; background: var(--slug-bg); padding: 2px 7px; border-radius: 6px; color: var(--slug-fg); }
    .err { color: #ef4444; font-size: 0.9rem; margin-top: 8px; }
    .hidden { display: none; }
    .grid4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 12px; }
    .kpi { border: 1px solid var(--border); border-radius: 12px; padding: 14px; background: var(--kpi-bg); }
    .kpi.win { background: var(--win-bg); border-color: var(--win-border); color: var(--win-fg); }
    .kpi.cost { background: var(--cost-bg); border-color: var(--cost-border); color: var(--cost-fg); }
    .kpi .lbl { font-size: 0.75rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; opacity: 0.8; }
    .kpi .val { font-size: 1.5rem; font-weight: 800; margin-top: 4px; font-variant-numeric: tabular-nums; }
    .kpi .sub2 { font-size: 0.78rem; margin-top: 3px; opacity: 0.8; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="row" style="justify-content:space-between;margin-bottom:18px;">
      <div>
        <h1>Coffee Platform Superadmin</h1>
        <p class="sub">Each shop runs in its own isolated Durable Object with its own SQLite database.</p>
      </div>
      <div class="row">
        <span class="theme-pill" role="group" aria-label="Color theme">
          <button type="button" data-theme="light" title="Light mode" aria-label="Light mode">☀️</button>
          <button type="button" data-theme="system" title="System theme" aria-label="System theme">💻</button>
          <button type="button" data-theme="dark" title="Dark mode" aria-label="Dark mode">🌙</button>
        </span>
        <a href="/" target="_blank" style="text-decoration:none;"><button type="button" class="sec">Browse Cafés Map</button></a>
        <button id="logoutBtn" class="sec hidden">Sign out</button>
      </div>
    </div>

    <div id="loginCard" class="card">
      <h2 style="margin:0 0 12px;font-size:1.1rem;">Superadmin Sign In</h2>
      <form id="loginForm" class="row">
        <input id="email" type="email" placeholder="Email" value="superadmin@coffee.local" required />
        <input id="password" type="password" placeholder="Password" required />
        <button type="submit">Sign in</button>
      </form>
      <div id="loginErr" class="err"></div>
    </div>

    <div id="app" class="hidden">
      <div class="card">
        <h2 style="margin:0 0 12px;font-size:1.1rem;">Network Loyalty P&amp;L (Last 30 Days)</h2>
        <div id="networkRoi" class="grid4"></div>
      </div>

      <div class="card">
        <h2 style="margin:0 0 12px;font-size:1.1rem;">Create New Coffee Shop</h2>
        <form id="createForm" class="row">
          <input id="newSlug" placeholder="slug (e.g. blue-bottle)" pattern="[a-z0-9][a-z0-9-]{0,31}" required />
          <input id="newName" placeholder="Shop Name" required />
          <input id="newStamps" type="number" min="1" max="30" value="8" style="width:82px" title="Stamps required" />
          <input id="newAddress" placeholder="Street address (e.g. Váci utca 12)" />
          <input id="newNeighborhood" placeholder="Neighborhood" style="width:140px" />
          <input id="newCity" placeholder="City" value="Budapest" style="width:115px" />
          <input id="newLat" type="number" step="0.0001" placeholder="Lat (47.4979)" style="width:125px" />
          <input id="newLng" type="number" step="0.0001" placeholder="Lng (19.0402)" style="width:125px" />
          <input id="newTagline" placeholder="Short tagline (optional)" style="flex:1;min-width:180px" />
          <button type="submit">Create Shop</button>
        </form>
        <div id="createErr" class="err"></div>
      </div>

      <div class="card">
        <h2 style="margin:0 0 12px;font-size:1.1rem;">Coffee Shops (Tenants)</h2>
        <div id="shopsList"></div>
      </div>
    </div>
  </div>

  <script>
    const loginCard = document.getElementById("loginCard");
    const app = document.getElementById("app");
    const logoutBtn = document.getElementById("logoutBtn");
    const shopsList = document.getElementById("shopsList");

    async function api(path, opts = {}) {
      const res = await fetch(path, {
        method: opts.method || (opts.body ? "POST" : "GET"),
        headers: opts.body ? { "content-type": "application/json" } : {},
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Request failed");
      return data;
    }

    async function load() {
      try {
        await api("/admin/api/me");
        loginCard.classList.add("hidden");
        app.classList.remove("hidden");
        logoutBtn.classList.remove("hidden");
        await renderShops();
      } catch {
        loginCard.classList.remove("hidden");
        app.classList.add("hidden");
        logoutBtn.classList.add("hidden");
      }
    }

    const euro = (c) => "€" + (Number(c || 0) / 100).toFixed(2);

    async function renderShops() {
      const [{ shops }, overview] = await Promise.all([
        api("/admin/api/shops"),
        api("/admin/api/overview?days=30").catch(() => null),
      ]);
      const roiBySlug = new Map();
      if (overview) {
        const t = overview.totals;
        document.getElementById("networkRoi").innerHTML = \`
          <div class="kpi win"><div class="lbl">Won from Members</div><div class="val">+\${euro(t.memberRevenueCents)}</div><div class="sub2">\${t.memberOrders} member orders vs \${t.guestOrders} guest</div></div>
          <div class="kpi cost"><div class="lbl">Free Coffees Cost</div><div class="val">−\${euro(t.freeCoffeeCostCents)}</div><div class="sub2">\${t.freeCoffeesCount} free coffees redeemed</div></div>
          <div class="kpi cost"><div class="lbl">Promo Discounts</div><div class="val">−\${euro(t.promoDiscountCostCents)}</div><div class="sub2">\${t.promoOrdersCount} discounted orders</div></div>
          <div class="kpi"><div class="lbl">Network ROI</div><div class="val">\${t.roiMultiple != null ? t.roiMultiple + "×" : "—"}</div><div class="sub2">Revenue per €1 given away</div></div>
        \`;
        for (const s of overview.shops || []) roiBySlug.set(s.slug, s.roi);
      }
      shopsList.innerHTML = "";
      for (const s of shops) {
        const r = roiBySlug.get(s.slug);
        const roiLine = r
          ? \` · Won +\${euro(r.memberRevenueCents)} · Giveaways −\${euro(r.totalGiveawayCostCents)}\${r.roiMultiple != null ? " (" + r.roiMultiple + "× ROI)" : ""}\`
          : "";
        const locParts = [s.config.address, s.config.neighborhood, s.config.city].filter(Boolean);
        const coordsLine = s.config.lat && s.config.lng ? \` (\${s.config.lat}, \${s.config.lng})\` : "";
        const locLine = locParts.length
          ? \`<div style="font-size:0.83rem;color:#57534e;margin-top:3px;">📍 \${locParts.join(", ")}\${coordsLine}</div>\`
          : \`<div style="font-size:0.8rem;color:#a8a29e;margin-top:3px;">📍 No location set</div>\`;
        const div = document.createElement("div");
        div.className = "shop";
        div.innerHTML = \`
          <div>
            <strong>\${s.name}</strong> <span class="slug">\${s.slug}</span>
            \${locLine}
            <div style="font-size:0.85rem;color:#78716c;margin-top:4px;">
              Stamps: \${s.config["stamps-required"] || 8} · Hours: \${s.config["opening-hour"] || 7}:00–\${s.config["closing-hour"] || 18}:00\${roiLine}
            </div>
          </div>
          <div class="row">
            <button type="button" class="sec" data-loc="\${s.slug}">Edit Location</button>
            <a href="/menu/\${s.slug}.html" target="_blank" style="text-decoration:none;"><button type="button" class="sec">Share Menu</button></a>
            <button class="sec" data-open="\${s.slug}" data-path="/kiosk">Kiosk</button>
            <button class="sec" data-imp="\${s.slug}" data-path="/barista">Barista</button>
            <button class="accent" data-imp="\${s.slug}" data-path="/owner">Log in as Owner</button>
          </div>
        \`;
        shopsList.appendChild(div);
      }
      const shopBySlug = new Map(shops.map((s) => [s.slug, s]));
      shopsList.querySelectorAll("[data-loc]").forEach((btn) => {
        btn.onclick = async () => {
          const slug = btn.dataset.loc;
          const s = shopBySlug.get(slug);
          const address = prompt("Street address:", s?.config.address || "");
          if (address === null) return;
          const neighborhood = prompt("Neighborhood:", s?.config.neighborhood || "");
          if (neighborhood === null) return;
          const city = prompt("City:", s?.config.city || "Budapest");
          if (city === null) return;
          const coords = prompt("Coordinates (lat, lng):", s?.config.lat && s?.config.lng ? \`\${s.config.lat}, \${s.config.lng}\` : "47.4979, 19.0402");
          if (coords === null) return;
          const [latRaw, lngRaw] = coords.split(",").map((x) => x.trim());
          await api(\`/admin/api/shops/\${slug}\`, {
            method: "PATCH",
            body: { address, neighborhood, city, lat: latRaw, lng: lngRaw },
          });
          await renderShops();
        };
      });
      shopsList.querySelectorAll("[data-open]").forEach((btn) => {
        btn.onclick = () => {
          document.cookie = \`cf_tenant=\${btn.dataset.open}; Path=/; SameSite=Lax\`;
          location.href = btn.dataset.path;
        };
      });
      shopsList.querySelectorAll("[data-imp]").forEach((btn) => {
        btn.onclick = async () => {
          const slug = btn.dataset.imp;
          const res = await api(\`/admin/api/shops/\${slug}/impersonate\`, { method: "POST" });
          localStorage.setItem(res.staffTokenKey, res.token);
          document.cookie = \`cf_tenant=\${slug}; Path=/; SameSite=Lax\`;
          location.href = btn.dataset.path;
        };
      });
    }

    document.getElementById("loginForm").onsubmit = async (e) => {
      e.preventDefault();
      document.getElementById("loginErr").textContent = "";
      try {
        await api("/admin/api/login", {
          body: {
            email: document.getElementById("email").value,
            password: document.getElementById("password").value,
          },
        });
        await load();
      } catch (err) {
        document.getElementById("loginErr").textContent = err.message;
      }
    };

    document.getElementById("createForm").onsubmit = async (e) => {
      e.preventDefault();
      document.getElementById("createErr").textContent = "";
      try {
        await api("/admin/api/shops", {
          body: {
            slug: document.getElementById("newSlug").value.trim(),
            name: document.getElementById("newName").value.trim(),
            stampsRequired: Number(document.getElementById("newStamps").value || 8),
            address: document.getElementById("newAddress").value.trim(),
            neighborhood: document.getElementById("newNeighborhood").value.trim(),
            city: document.getElementById("newCity").value.trim(),
            lat: document.getElementById("newLat").value.trim(),
            lng: document.getElementById("newLng").value.trim(),
            tagline: document.getElementById("newTagline").value.trim(),
          },
        });
        document.getElementById("newSlug").value = "";
        document.getElementById("newName").value = "";
        document.getElementById("newAddress").value = "";
        document.getElementById("newNeighborhood").value = "";
        document.getElementById("newLat").value = "";
        document.getElementById("newLng").value = "";
        document.getElementById("newTagline").value = "";
        await renderShops();
      } catch (err) {
        document.getElementById("createErr").textContent = err.message;
      }
    };

    logoutBtn.onclick = async () => {
      await api("/admin/api/logout", { method: "POST" });
      await load();
    };

    (function () {
      const mq = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)");
      const current = () => {
        try { const v = localStorage.getItem("coffee_theme"); return v === "light" || v === "dark" ? v : "system"; } catch { return "system"; }
      };
      const apply = (mode) => {
        const dark = mode === "dark" || (mode !== "light" && mq && mq.matches);
        document.documentElement.classList.toggle("dark", dark);
        document.documentElement.style.colorScheme = dark ? "dark" : "light";
        document.querySelectorAll("[data-theme]").forEach((b) => b.classList.toggle("active", b.dataset.theme === mode));
      };
      document.querySelectorAll("[data-theme]").forEach((btn) => {
        btn.onclick = () => {
          const mode = btn.dataset.theme || "system";
          try { if (mode === "system") localStorage.removeItem("coffee_theme"); else localStorage.setItem("coffee_theme", mode); } catch {}
          apply(mode);
        };
      });
      if (mq && mq.addEventListener) mq.addEventListener("change", () => { if (current() === "system") apply("system"); });
      apply(current());
    })();

    load();
  </script>
</body>
</html>
`;
