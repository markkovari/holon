let currentAppSlug = null;

async function loadUser() {
  const pill = document.getElementById('user-pill');
  try {
    const res = await fetch('/api/me');
    if (!res.ok) {
      pill.textContent = 'Sign in required (Tailscale / Google OAuth)';
      return;
    }
    const me = await res.json();
    pill.textContent = `${me.subject} (${me.provider})`;
  } catch {
    pill.textContent = 'Auth unavailable';
  }
}

async function loadApps() {
  const grid = document.getElementById('apps-grid');
  try {
    const res = await fetch('/api/apps');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const apps = data.apps || [];
    if (apps.length === 0) {
      grid.innerHTML = '<p class="muted">No deployed apps found.</p>';
      return;
    }
    grid.innerHTML = apps.map(app => {
      const ok = app.health === 'ok';
      const triggers = (app.triggers || ['http']).join(', ');
      return `
        <div class="app-card">
          <div class="app-top">
            <span class="app-name">${app.name}</span>
            <span class="health ${ok ? 'ok' : 'down'}">${app.health}</span>
          </div>
          <div class="meta-row">${app.description || 'Holon managed workload'}</div>
          ${app.name === 'portal'
            ? `<span class="app-url">${app.url}</span>`
            : `<a class="app-url" href="/?app=${encodeURIComponent(app.name)}" onclick="event.preventDefault(); openApp('${app.name}', '/apps/${encodeURIComponent(app.name)}')">${app.url}</a>`}
          <div class="meta-row">Data: ${app.data_source || 'shared-analytics'} · Triggers: ${triggers}</div>
          <div class="meta-row">Walgit: ${app.walgit_commit || 'untracked'}</div>
        </div>
      `;
    }).join('');
  } catch (err) {
    grid.innerHTML = `<p class="muted">Failed to load apps: ${err.message}</p>`;
  }
}

async function pollJob(slug, statusEl, logEl, onDone) {
  while (true) {
    await new Promise(r => setTimeout(r, 1500));
    const res = await fetch(`/api/apps/${encodeURIComponent(slug)}/status`);
    if (!res.ok) break;
    const job = await res.json();
    statusEl.textContent = `Stage: ${job.stage}`;
    logEl.textContent = (job.log || []).join('\n') + (job.url ? `\n[live] ${job.url}` : '');
    if (job.stage === 'deployed' || job.stage.endsWith('-failed')) {
      if (onDone) await onDone(job);
      break;
    }
  }
}

document.getElementById('refresh-btn').addEventListener('click', loadApps);

document.getElementById('create-app-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const slug = document.getElementById('app-slug').value.trim();
  const profile = 'unrestricted';
  const prompt = document.getElementById('app-prompt').value.trim();
  const btn = document.getElementById('deploy-btn');
  const statusEl = document.getElementById('pipeline-status');
  const logEl = document.getElementById('pipeline-log');

  btn.disabled = true;
  statusEl.textContent = 'Stage: generating...';
  logEl.classList.remove('hidden');
  logEl.textContent = `[portal] Starting pipeline for "${slug}"...\n`;

  try {
    const res = await fetch('/api/apps', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug, profile, prompt })
    });
    const body = await res.json();
    if (!res.ok) {
      statusEl.textContent = `Failed: ${body.error || res.status}`;
      logEl.textContent += `[error] ${JSON.stringify(body, null, 2)}\n`;
    } else {
      await pollJob(slug, statusEl, logEl, async () => {
        await loadApps();
      });
    }
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

async function loadViews() {
  const el = document.getElementById('views-list');
  const res = await fetch('/api/views');
  const data = await res.json();
  const views = data.views || [];
  el.innerHTML = views.length === 0 ? '<p class="muted">No proposed custom views yet.</p>' : views.map(v => `
    <div class="stack-row">
      <div>
        <strong>${v.name}</strong> <span class="badge">${v.approved ? 'approved' : 'pending'}</span>
        <div class="meta-row">${v.description || ''} · <code>${v.sql_query}</code></div>
      </div>
      ${v.approved ? '' : `<button onclick="approveView('${v.name}')">Approve</button>`}
    </div>
  `).join('');
}

window.approveView = async (name) => {
  await fetch(`/api/views/${encodeURIComponent(name)}/approve`, { method: 'POST' });
  loadViews();
};

async function loadAgents() {
  const el = document.getElementById('agents-list');
  const res = await fetch('/api/agents');
  const data = await res.json();
  const agents = data.agents || [];
  el.innerHTML = agents.length === 0 ? '<p class="muted">No scheduled agents yet.</p>' : agents.map(a => `
    <div class="stack-row">
      <div>
        <strong>${a.slug}</strong> <span class="badge">${a.role}</span>
        <div class="meta-row">Cron: <code>${a.schedule}</code> · ${a.prompt}</div>
      </div>
      <span class="health ok">${a.status}</span>
    </div>
  `).join('');
}

document.getElementById('create-agent-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  await fetch('/api/agents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      slug: document.getElementById('agent-slug').value.trim(),
      schedule: document.getElementById('agent-schedule').value.trim(),
      role: document.getElementById('agent-role').value.trim(),
      prompt: document.getElementById('agent-prompt').value.trim()
    })
  });
  document.getElementById('agent-slug').value = '';
  document.getElementById('agent-prompt').value = '';
  loadAgents();
});

async function loadAudit() {
  const el = document.getElementById('audit-list');
  const res = await fetch('/api/audit');
  const data = await res.json();
  const rows = data.audit || [];
  el.innerHTML = rows.length === 0 ? '<p class="muted">No audit events yet.</p>' : rows.map(r => `
    <div class="stack-row">
      <div><strong>${r.action}</strong> on <code>${r.target}</code> by ${r.actor}</div>
      <span class="badge">${r.status}</span>
    </div>
  `).join('');
}

document.querySelectorAll('.nav-pill').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-pill').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const tab = btn.dataset.tab;
    ['apps', 'create', 'views', 'agents', 'audit'].forEach(t => {
      document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== tab);
    });
    if (tab === 'views') loadViews();
    if (tab === 'agents') loadAgents();
    if (tab === 'audit') loadAudit();
  });
});

document.getElementById('refresh-views-btn').addEventListener('click', loadViews);
document.getElementById('refresh-audit-btn').addEventListener('click', loadAudit);

function openApp(name, url, push = true) {
  currentAppSlug = name;
  const frame = document.getElementById('app-frame');
  const main = document.getElementById('portal-main');
  const homeBtn = document.getElementById('home-btn');
  const editToggle = document.getElementById('edit-toggle-btn');
  const navPills = document.getElementById('nav-pills');
  const title = document.getElementById('shell-title');
  frame.src = url;
  frame.classList.remove('hidden');
  main.classList.add('hidden');
  navPills.classList.add('hidden');
  homeBtn.classList.remove('hidden');
  editToggle.classList.remove('hidden');
  title.textContent = `Holon · ${name}`;
  if (push) {
    history.pushState({ app: name, url }, '', `?app=${encodeURIComponent(name)}`);
  }
}

document.getElementById('home-btn').addEventListener('click', () => {
  currentAppSlug = null;
  document.getElementById('app-frame').classList.add('hidden');
  document.getElementById('app-frame').src = 'about:blank';
  document.getElementById('portal-main').classList.remove('hidden');
  document.getElementById('nav-pills').classList.remove('hidden');
  document.getElementById('home-btn').classList.add('hidden');
  document.getElementById('edit-toggle-btn').classList.add('hidden');
  document.getElementById('edit-bar').classList.add('hidden');
  document.getElementById('edit-log').classList.add('hidden');
  document.getElementById('shell-title').textContent = 'Holon Self-Service Portal';
  history.pushState({}, '', '/');
});

document.getElementById('edit-toggle-btn').addEventListener('click', () => {
  document.getElementById('edit-bar').classList.toggle('hidden');
});

document.getElementById('edit-submit-btn').addEventListener('click', async () => {
  if (!currentAppSlug) return;
  const prompt = document.getElementById('edit-prompt').value.trim();
  if (!prompt) return;
  const btn = document.getElementById('edit-submit-btn');
  const statusEl = document.getElementById('edit-status');
  const editLog = document.getElementById('edit-log');
  btn.disabled = true;
  statusEl.textContent = 'Updating...';
  editLog.classList.remove('hidden');
  editLog.textContent = `[edit] Sending prompt to agent for "${currentAppSlug}"...\n`;
  const res = await fetch(`/api/apps/${encodeURIComponent(currentAppSlug)}/edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt })
  });
  if (res.ok) {
    await pollJob(currentAppSlug, statusEl, editLog, async (job) => {
      if (job.stage === 'deployed') {
        document.getElementById('app-frame').src = `/apps/${currentAppSlug}?t=${Date.now()}`;
        document.getElementById('edit-prompt').value = '';
      }
    });
  } else {
    statusEl.textContent = 'Edit failed';
  }
  btn.disabled = false;
});

window.addEventListener('popstate', () => {
  const slug = new URLSearchParams(location.search).get('app');
  if (slug) openApp(slug, `/apps/${slug}`, false);
  else document.getElementById('home-btn').click();
});

const initialApp = new URLSearchParams(location.search).get('app');
if (initialApp) openApp(initialApp, `/apps/${initialApp}`, false);

window.openApp = openApp;
loadUser();
loadApps();
