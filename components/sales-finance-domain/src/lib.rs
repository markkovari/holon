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
        world: "salesfinance:app/sales-finance-app",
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
  <title>Sales &amp; Finance — Project Hours</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0b0e14; color: #e6edf3; padding: 2rem; }
    h1 { margin: 0 0 0.25rem; font-size: 1.4rem; }
    .sub { color: #8b949e; margin-bottom: 1.5rem; font-size: 0.9rem; }
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 1rem; margin-bottom: 1.5rem; }
    .kpi { background: #131822; border: 1px solid #232b3a; border-radius: 10px; padding: 1rem; }
    .kpi .label { color: #8b949e; font-size: 0.8rem; }
    .kpi .val { font-size: 1.5rem; font-weight: 600; margin-top: 0.25rem; color: #58a6ff; }
    table { width: 100%; border-collapse: collapse; background: #131822; border: 1px solid #232b3a; border-radius: 10px; overflow: hidden; }
    th, td { text-align: left; padding: 0.75rem 1rem; border-bottom: 1px solid #232b3a; font-size: 0.9rem; }
    th { color: #8b949e; font-weight: 500; font-size: 0.8rem; text-transform: uppercase; }
    .pill { padding: 0.15rem 0.5rem; border-radius: 999px; font-size: 0.75rem; background: rgba(63,185,80,0.15); color: #3fb950; }
  </style>
</head>
<body>
  <h1>Sales &amp; Finance — Project Hours</h1>
  <div class="sub">Logged vs. billable hours across active client &amp; internal projects</div>
  <div class="kpis" id="kpis"></div>
  <table>
    <thead>
      <tr><th>Project</th><th>Logged Hours</th><th>Billable Hours</th><th>Billable %</th><th>Contributors</th></tr>
    </thead>
    <tbody id="rows"></tbody>
  </table>
  <script>
    fetch('/apps/sales-finance/api/summary').catch(() => fetch('/api/summary'))
      .then(r => r.json())
      .then(d => {
        document.getElementById('kpis').innerHTML = `
          <div class="kpi"><div class="label">Total Logged</div><div class="val">${d.totals.logged_hours}h</div></div>
          <div class="kpi"><div class="label">Total Billable</div><div class="val">${d.totals.billable_hours}h</div></div>
          <div class="kpi"><div class="label">Utilization</div><div class="val">${d.totals.utilization_pct}%</div></div>
        `;
        document.getElementById('rows').innerHTML = d.projects.map(p => `
          <tr>
            <td><strong>${p.name}</strong> <span style="color:#8b949e">(${p.key})</span></td>
            <td>${p.logged_hours}h</td>
            <td>${p.billable_hours}h</td>
            <td><span class="pill">${p.billable_pct}%</span></td>
            <td style="color:#8b949e">${p.contributors.join(', ')}</td>
          </tr>
        `).join('');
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
        if path == "/api/summary" || path == "/apps/sales-finance/api/summary" {
            let payload = json!({
                "totals": {
                    "logged_hours": 142.5,
                    "billable_hours": 118.0,
                    "utilization_pct": 82.8
                },
                "projects": [
                    { "key": "HOLON", "name": "Holon Platform", "logged_hours": 64.5, "billable_hours": 52.0, "billable_pct": 80.6, "contributors": ["kovarimarkofficial@gmail.com", "alice@holon"] },
                    { "key": "ACME", "name": "Acme Cloud Migration", "logged_hours": 48.0, "billable_hours": 46.0, "billable_pct": 95.8, "contributors": ["alice@holon", "bob@holon"] },
                    { "key": "OPS", "name": "Internal Ops & Support", "logged_hours": 30.0, "billable_hours": 20.0, "billable_pct": 66.7, "contributors": ["bob@holon"] }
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
