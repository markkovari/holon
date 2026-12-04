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
use bindings::wasi::http::outgoing_handler;
use bindings::wasi::http::types::{
    Fields, IncomingBody, IncomingRequest, Method, OutgoingBody, OutgoingRequest, OutgoingResponse,
    ResponseOutparam, Scheme,
};
use serde_json::{json, Value};

struct Component;

fn read_body(body: IncomingBody) -> Vec<u8> {
    let Ok(stream) = body.stream() else { return Vec::new() };
    let mut out = Vec::new();
    loop {
        match stream.blocking_read(8192) {
            Ok(chunk) if chunk.is_empty() => break,
            Ok(chunk) => out.extend_from_slice(&chunk),
            Err(_) => break,
        }
    }
    drop(stream);
    let _ = IncomingBody::finish(body);
    out
}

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

fn query_datalake(view: &str, caller: &str) -> Value {
    let headers = Fields::new();
    let _ = headers.set(&"content-type".to_string(), &[b"application/json".to_vec()]);
    let _ = headers.set(&"tailscale-user-login".to_string(), &[caller.as_bytes().to_vec()]);
    let req = OutgoingRequest::new(headers);
    let _ = req.set_method(&Method::Post);
    let _ = req.set_scheme(Some(&Scheme::Http));
    let _ = req.set_authority(Some("127.0.0.1:8096"));
    let _ = req.set_path_with_query(Some(&format!("/v1/query/{view}")));
    if let Ok(body) = req.body() {
        if let Ok(stream) = body.write() {
            let _ = stream.blocking_write_and_flush(b"{}");
            drop(stream);
        }
        let _ = OutgoingBody::finish(body, None);
    }
    let Ok(fut) = outgoing_handler::handle(req, None) else { return json!([]); };
    fut.subscribe().block();
    let Some(Ok(Ok(resp))) = fut.get() else { return json!([]); };
    let Ok(in_body) = resp.consume() else { return json!([]); };
    let bytes = read_body(in_body);
    serde_json::from_slice::<Value>(&bytes)
        .ok()
        .and_then(|v| v.get("rows").cloned())
        .unwrap_or_else(|| json!([]))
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
    .sub { color: #8b949e; font-size: 0.85rem; margin-bottom: 1rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 1rem; margin-top: 1rem; }
    .card { background: #131822; border: 1px solid #232b3a; border-radius: 10px; padding: 1.2rem; }
    .card h2 { margin: 0 0 0.75rem; font-size: 1rem; color: #58a6ff; }
    ul { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.5rem; }
    li { background: #0b0e14; border: 1px solid #232b3a; border-radius: 6px; padding: 0.6rem 0.75rem; font-size: 0.9rem; }
    .muted { color: #8b949e; font-size: 0.8rem; }
  </style>
</head>
<body>
  <h1>Team Pulse Dashboard</h1>
  <div class="sub">Live from comp-datalake (PostgreSQL)</div>
  <div class="grid">
    <div class="card"><h2>Upcoming Vacations</h2><ul id="vacations"></ul></div>
    <div class="card"><h2>Open Tasks</h2><ul id="tasks"></ul></div>
    <div class="card"><h2>Active Claude Sessions</h2><ul id="sessions"></ul></div>
  </div>
  <script>
    const base = location.pathname.startsWith('/apps/team-pulse') ? '/apps/team-pulse' : '';
    fetch(base + '/api/pulse')
      .then(r => r.json())
      .then(d => {
        document.getElementById('vacations').innerHTML = (d.vacations || []).map(v => `<li><strong>${v.display_name || v.user_login}</strong><div class="muted">${v.start_date} – ${v.end_date}</div></li>`).join('') || '<li class="muted">None</li>';
        document.getElementById('tasks').innerHTML = (d.tasks || []).map(t => `<li><strong>${t.title}</strong><div class="muted">${t.status} · ${t.assignee}</div></li>`).join('') || '<li class="muted">None</li>';
        document.getElementById('sessions').innerHTML = (d.sessions || []).map(s => `<li><strong>${s.user_login}</strong><div class="muted">${s.repo} · ${s.started_at}</div></li>`).join('') || '<li class="muted">None</li>';
      });
  </script>
</body>
</html>"#;

impl Guest for Component {
    fn handle(request: IncomingRequest, response_out: ResponseOutparam) {
        let path = request.path_with_query().unwrap_or_else(|| "/".to_string());
        let path = path.split('?').next().unwrap_or("/");
        let caller = request
            .headers()
            .entries()
            .into_iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("tailscale-user-login"))
            .and_then(|(_, v)| String::from_utf8(v).ok())
            .unwrap_or_else(|| "mark@holon".to_string());

        if path == "/healthz" {
            send(response_out, 200, "application/json", br#"{"status":"ok"}"#);
            return;
        }
        if path == "/api/pulse" || path == "/apps/team-pulse/api/pulse" {
            let payload = json!({
                "vacations": query_datalake("upcoming_vacations", &caller),
                "tasks": query_datalake("open_tasks", &caller),
                "sessions": query_datalake("active_claude_sessions", &caller)
            });
            let bytes = serde_json::to_vec(&payload).unwrap_or_default();
            send(response_out, 200, "application/json", &bytes);
            return;
        }
        send(response_out, 200, "text/html; charset=utf-8", INDEX_HTML.as_bytes());
    }
}

bindings::export!(Component with_types_in bindings);
