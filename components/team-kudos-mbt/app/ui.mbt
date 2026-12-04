///|
pub let index_html : String =
  #|<!doctype html>
  #|<html lang="en">
  #|<head>
  #|  <meta charset="utf-8" />
  #|  <meta name="viewport" content="width=device-width,initial-scale=1" />
  #|  <title>Team Kudos · MoonBit WASIP2</title>
  #|  <style>
  #|    :root { --bg: #0b0e14; --card: #131822; --border: #232b3a; --text: #e6edf3; --muted: #8b949e; --accent: #f59e0b; --moon: #c084fc; }
  #|    * { box-sizing: border-box; }
  #|    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); padding: 2rem 1.25rem; max-width: 860px; margin-inline: auto; }
  #|    .header { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; margin-bottom: 1.5rem; flex-wrap: wrap; }
  #|    h1 { margin: 0 0 0.35rem; font-size: 1.5rem; letter-spacing: -0.02em; }
  #|    .sub { color: var(--muted); font-size: 0.88rem; }
  #|    .badge { display: inline-flex; align-items: center; gap: 0.4rem; padding: 0.35rem 0.7rem; border-radius: 999px; font-size: 0.78rem; font-weight: 600; background: rgba(192,132,252,0.14); color: var(--moon); border: 1px solid rgba(192,132,252,0.35); }
  #|    form { display: grid; grid-template-columns: 1fr 150px; gap: 0.65rem; background: var(--card); border: 1px solid var(--border); padding: 1rem; border-radius: 12px; margin-bottom: 1.25rem; }
  #|    .full { grid-column: 1 / -1; display: flex; gap: 0.65rem; }
  #|    input, select { background: var(--bg); border: 1px solid var(--border); color: var(--text); padding: 0.58rem 0.75rem; border-radius: 8px; font-size: 0.9rem; width: 100%; }
  #|    button.primary { background: var(--accent); color: #0b0e14; border: none; padding: 0.58rem 1.15rem; border-radius: 8px; font-weight: 700; cursor: pointer; white-space: nowrap; }
  #|    button.primary:hover { filter: brightness(1.08); }
  #|    .filters { display: flex; gap: 0.45rem; flex-wrap: wrap; margin-bottom: 1rem; }
  #|    .pill { background: var(--card); color: var(--muted); border: 1px solid var(--border); padding: 0.35rem 0.75rem; border-radius: 999px; cursor: pointer; font-size: 0.82rem; font-weight: 600; }
  #|    .pill.active { color: var(--accent); border-color: var(--accent); background: rgba(245,158,11,0.12); }
  #|    .list { display: flex; flex-direction: column; gap: 0.75rem; }
  #|    .card { display: flex; justify-content: space-between; align-items: center; gap: 1rem; background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 0.95rem 1.15rem; }
  #|    .to { font-weight: 700; color: var(--accent); }
  #|    .cat { display: inline-block; font-size: 0.74rem; padding: 0.15rem 0.5rem; border-radius: 6px; background: #1c2433; color: #93c5fd; margin-left: 0.4rem; }
  #|    .msg { margin: 0.35rem 0 0.25rem; line-height: 1.45; }
  #|    .meta { color: var(--muted); font-size: 0.8rem; }
  #|    .clap-btn { background: #1c2433; color: var(--text); border: 1px solid var(--border); padding: 0.5rem 0.9rem; border-radius: 10px; cursor: pointer; font-weight: 700; font-size: 0.9rem; min-width: 72px; }
  #|    .clap-btn:hover, .clap-btn.clapped { border-color: var(--accent); color: var(--accent); background: rgba(245,158,11,0.14); }
  #|  </style>
  #|</head>
  #|<body>
  #|  <div class="header">
  #|    <div>
  #|      <h1>Team Kudos Wall</h1>
  #|      <div class="sub">Persisted via holon:datalake/app-db WIT (zero HTTP egress · app_team_kudos.kudos) · signed in as <span id="whoami">…</span></div>
  #|    </div>
  #|    <span class="badge">🌙 MoonBit · wasm32-wasip2</span>
  #|  </div>
  #|  <form id="kudo-form">
  #|    <input id="recipient" placeholder="Who deserves kudos? (e.g. alice@holon)" required />
  #|    <select id="category">
  #|      <option value="Shipping">Shipping</option>
  #|      <option value="Debugging">Debugging</option>
  #|      <option value="Craft">Craft</option>
  #|      <option value="Infra">Infra</option>
  #|      <option value="Mentoring">Mentoring</option>
  #|    </select>
  #|    <div class="full">
  #|      <input id="message" placeholder="What did they crush today?" required />
  #|      <button class="primary" type="submit">Send Kudos</button>
  #|    </div>
  #|  </form>
  #|  <div class="filters" id="filters"></div>
  #|  <div class="list" id="list"></div>
  #|  <script>
  #|    const base = location.pathname.startsWith('/apps/team-kudos') ? '/apps/team-kudos' : '';
  #|    let currentCat = 'All';
  #|    let allItems = [];
  #|    function esc(s) {
  #|      return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  #|    }
  #|    function render() {
  #|      const cats = ['All', 'Shipping', 'Debugging', 'Craft', 'Infra', 'Mentoring'];
  #|      document.getElementById('filters').innerHTML = cats.map(c =>
  #|        `<button class="pill ${c === currentCat ? 'active' : ''}" onclick="setCat('${c}')">${c}</button>`
  #|      ).join('');
  #|      const shown = currentCat === 'All' ? allItems : allItems.filter(i => i.category === currentCat);
  #|      document.getElementById('list').innerHTML = shown.map(i => `
  #|        <div class="card">
  #|          <div>
  #|            <div><span class="to">@${esc(i.recipient)}</span><span class="cat">${esc(i.category)}</span></div>
  #|            <div class="msg">${esc(i.message)}</div>
  #|            <div class="meta">from ${esc(i.sender)}</div>
  #|          </div>
  #|          <button class="clap-btn ${i.clapped ? 'clapped' : ''}" onclick="clap(${i.id})">👏 ${i.claps}</button>
  #|        </div>
  #|      `).join('') || '<div class="sub">No kudos in this category yet — send the first one!</div>';
  #|    }
  #|    window.setCat = (c) => { currentCat = c; render(); };
  #|    window.clap = async (id) => {
  #|      await fetch(base + '/api/kudos/clap', {
  #|        method: 'POST',
  #|        headers: { 'Content-Type': 'application/json' },
  #|        body: JSON.stringify({ id })
  #|      });
  #|      await load();
  #|    };
  #|    async function load() {
  #|      const r = await fetch(base + '/api/kudos');
  #|      const d = await r.json();
  #|      allItems = d.items || [];
  #|      document.getElementById('whoami').textContent = d.user || 'team@holon';
  #|      render();
  #|    }
  #|    document.getElementById('kudo-form').addEventListener('submit', async (e) => {
  #|      e.preventDefault();
  #|      const recipient = document.getElementById('recipient').value.trim();
  #|      const category = document.getElementById('category').value;
  #|      const message = document.getElementById('message').value.trim();
  #|      if (!recipient || !message) return;
  #|      await fetch(base + '/api/kudos', {
  #|        method: 'POST',
  #|        headers: { 'Content-Type': 'application/json' },
  #|        body: JSON.stringify({ recipient, category, message })
  #|      });
  #|      document.getElementById('message').value = '';
  #|      await load();
  #|    });
  #|    load();
  #|  </script>
  #|</body>
  #|</html>
