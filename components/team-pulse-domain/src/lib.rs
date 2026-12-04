#[allow(warnings)]
mod bindings {
    wit_bindgen::generate!({
        path: [
            "../../wit/deps/wasi-io-0.2.0",
            "../../wit/deps/wasi-cli-0.2.0",
            "../../wit/deps/wasi-random-0.2.0",
            "../../wit/deps/wasi-clocks-0.2.0",
            "../../wit/deps/wasi-http-0.2.0",
            "../../wit/deps/wasi-config-0.2.0-rc.1",
            "wit",
        ],
        world: "starter:app/starter-app",
        generate_all,
    });
}

use bindings::exports::wasi::http::incoming_handler::Guest;
use bindings::wasi::http::types::{
    Fields, IncomingRequest, OutgoingBody, OutgoingResponse, ResponseOutparam,
};
use serde_json::json;

struct Component;

fn send(outparam: ResponseOutparam, status: u16, content_type: &str, body: &[u8]) {
    let headers = Fields::new();
    let _ = headers.set(&"content-type".to_string(), &[content_type.as_bytes().to_vec()]);
    let resp = OutgoingResponse::new(headers);
    let _ = resp.set_status_code(status);
    let out_body = resp.body().expect("body");
    ResponseOutparam::set(outparam, Ok(resp));
    if !body.is_empty() {
        let stream = out_body.write().expect("stream");
        for chunk in body.chunks(4096) {
            let _ = stream.blocking_write_and_flush(chunk);
        }
        drop(stream);
    }
    let _ = OutgoingBody::finish(out_body, None);
}

const INDEX_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Team Pulse</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0b0e14; color: #e6edf3; padding: 2rem; }
    h1 { margin-top: 0; font-size: 1.4rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 1rem; margin-top: 1.5rem; }
    .card { background: #131822; border: 1px solid #232b3a; border-radius: 10px; padding: 1.2rem; }
    .card h2 { margin: 0 0 0.75rem; font-size: 1rem; color: #58a6ff; }
    ul { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.5rem; }
    li { background: #0b0e14; border: 1px solid #232b3a; border-radius: 6px; padding: 0.6rem 0.75rem; font-size: 0.9rem; }
    .muted { color: #8b949e; font-size: 0.8rem; }
  </style>
</head>
<body>
  <h1>Team Pulse Dashboard</h1>
  <div class="grid">
    <div class="card"><h2>Upcoming Vacations</h2><ul id="vacations"></ul></div>
    <div class="card"><h2>Open Tasks</h2><ul id="tasks"></ul></div>
    <div class="card"><h2>Active Claude Sessions</h2><ul id="sessions"></ul></div>
  </div>
  <script>
    fetch('/apps/team-pulse/api/pulse').catch(() => fetch('/api/pulse'))
      .then(r => r.json())
      .then(d => {
        document.getElementById('vacations').innerHTML = d.vacations.map(v => `<li><strong>${v.name}</strong><div class="muted">${v.dates}</div></li>`).join('');
        document.getElementById('tasks').innerHTML = d.tasks.map(t => `<li><strong>${t.title}</strong><div class="muted">${t.status} · ${t.assignee}</div></li>`).join('');
        document.getElementById('sessions').innerHTML = d.sessions.map(s => `<li><strong>${s.user}</strong><div class="muted">${s.repo} · ${s.started}</div></li>`).join('');
      });
  </script>
</body>
</html>"#;

impl Guest for Component {
    fn handle(request: IncomingRequest, response_out: ResponseOutparam) {
        let path = request.path_with_query().unwrap_or_else(|| "/".to_string());
        let path = path.split('?').next().unwrap_or("/");
        if path == "/healthz" {
            send(response_out, 200, "application/json", br#"{"status":"ok"}"#);
            return;
        }
        if path == "/api/pulse" || path == "/apps/team-pulse/api/pulse" {
            let payload = json!({
                "vacations": [
                    { "name": "Alice", "dates": "Dec 12 – Dec 16" },
                    { "name": "Bob", "dates": "Dec 19 – Dec 24" }
                ],
                "tasks": [
                    { "title": "Wire analytics:query to Postgres", "status": "in_progress", "assignee": "Mark" },
                    { "title": "Add Google OAuth callback", "status": "open", "assignee": "Alice" }
                ],
                "sessions": [
                    { "user": "mark@holon", "repo": "holon", "started": "12m ago" }
                ]
            });
            let bytes = serde_json::to_vec(&payload).unwrap_or_default();
            send(response_out, 200, "application/json", &bytes);
            return;
        }
        send(response_out, 200, "text/html; charset=utf-8", INDEX_HTML.as_bytes());
    }
}

bindings::export!(Component with_types_in bindings);
