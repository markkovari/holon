export const ADMIN_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Coffee Platform — Superadmin</title>
  <style>
    :root { color-scheme: light; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; }
    body { margin: 0; background: #f6f3ee; color: #1c1917; }
    .wrap { max-width: 880px; margin: 40px auto; padding: 0 20px; }
    h1 { font-size: 1.6rem; margin: 0 0 6px; }
    .sub { color: #78716c; margin: 0 0 24px; font-size: 0.95rem; }
    .card { background: #fff; border: 1px solid #e7e5e4; border-radius: 14px; padding: 20px; margin-bottom: 18px; box-shadow: 0 1px 3px rgba(0,0,0,.04); }
    .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
    input { padding: 9px 12px; border: 1px solid #d6d3d1; border-radius: 8px; font-size: 0.95rem; }
    button { padding: 9px 14px; border: 0; border-radius: 8px; font-size: 0.9rem; font-weight: 600; cursor: pointer; background: #292524; color: #fff; }
    button.sec { background: #e7e5e4; color: #1c1917; }
    button.accent { background: #92400e; color: #fff; }
    .shop { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 14px 0; border-top: 1px solid #f0ece6; flex-wrap: wrap; }
    .shop:first-child { border-top: 0; padding-top: 0; }
    .slug { font-family: ui-monospace, monospace; font-size: 0.82rem; background: #f5f5f4; padding: 2px 7px; border-radius: 6px; color: #57534e; }
    .err { color: #b91c1c; font-size: 0.9rem; margin-top: 8px; }
    .hidden { display: none; }
    .grid4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 12px; }
    .kpi { border: 1px solid #e7e5e4; border-radius: 12px; padding: 14px; background: #faf8f5; }
    .kpi.win { background: #ecfdf5; border-color: #a7f3d0; color: #065f46; }
    .kpi.cost { background: #fffbeb; border-color: #fde68a; color: #92400e; }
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
        <a href="/shops" target="_blank" style="text-decoration:none;"><button type="button" class="sec">Browse Cafés Map</button></a>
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
            <button class="sec" data-open="\${s.slug}" data-path="/">Kiosk</button>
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

    load();
  </script>
</body>
</html>
`;
