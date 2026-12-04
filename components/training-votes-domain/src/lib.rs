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
        world: "training:app/training-votes-app",
        generate_all,
    });
}

use bindings::exports::wasi::http::incoming_handler::Guest;
use bindings::wasi::http::types::{
    Fields, IncomingBody, IncomingRequest, Method, OutgoingBody, OutgoingResponse, ResponseOutparam,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Serialize, Deserialize)]
struct TrainingItem {
    id: u64,
    topic: String,
    category: String,
    requested_by: String,
    votes: u64,
}

static ITEMS: OnceLock<Mutex<Vec<TrainingItem>>> = OnceLock::new();

fn store() -> &'static Mutex<Vec<TrainingItem>> {
    ITEMS.get_or_init(|| {
        Mutex::new(vec![
            TrainingItem {
                id: 1,
                topic: "Wasm & WASI Component Model Deep Dive".to_string(),
                category: "Engineering".to_string(),
                requested_by: "alice@holon".to_string(),
                votes: 14,
            },
            TrainingItem {
                id: 2,
                topic: "PostgreSQL Performance & Indexing".to_string(),
                category: "Data".to_string(),
                requested_by: "bob@holon".to_string(),
                votes: 11,
            },
            TrainingItem {
                id: 3,
                topic: "Tailscale & Zero-Trust Networking".to_string(),
                category: "Infra".to_string(),
                requested_by: "kovarimarkofficial@gmail.com".to_string(),
                votes: 9,
            },
            TrainingItem {
                id: 4,
                topic: "Rust Async & Tokio Patterns".to_string(),
                category: "Engineering".to_string(),
                requested_by: "alice@holon".to_string(),
                votes: 7,
            },
        ])
    })
}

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

const INDEX_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Training Needs &amp; Voting</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0b0e14; color: #e6edf3; padding: 2rem; max-width: 820px; margin-inline: auto; }
    h1 { margin: 0 0 0.25rem; font-size: 1.4rem; }
    .sub { color: #8b949e; margin-bottom: 1.5rem; font-size: 0.9rem; }
    form { display: flex; gap: 0.6rem; margin-bottom: 1.5rem; flex-wrap: wrap; }
    input, select { background: #131822; border: 1px solid #232b3a; color: #e6edf3; padding: 0.55rem 0.75rem; border-radius: 6px; font-size: 0.9rem; }
    input { flex: 1; min-width: 220px; }
    button { background: #58a6ff; color: #0b0e14; border: none; padding: 0.55rem 1rem; border-radius: 6px; font-weight: 600; cursor: pointer; }
    .list { display: flex; flex-direction: column; gap: 0.75rem; }
    .item { display: flex; justify-content: space-between; align-items: center; background: #131822; border: 1px solid #232b3a; border-radius: 10px; padding: 0.9rem 1.1rem; }
    .meta { color: #8b949e; font-size: 0.8rem; margin-top: 0.2rem; }
    .vote-btn { background: #1c2433; color: #e6edf3; border: 1px solid #232b3a; padding: 0.45rem 0.85rem; border-radius: 8px; cursor: pointer; font-weight: 600; }
    .vote-btn:hover { border-color: #58a6ff; color: #58a6ff; }
  </style>
</head>
<body>
  <h1>Training Needs &amp; Voting</h1>
  <div class="sub">Request a training topic or upvote what the team should run next</div>
  <form id="add-form">
    <input id="topic" placeholder="What training do you need?" required />
    <select id="category">
      <option value="Engineering">Engineering</option>
      <option value="Data">Data</option>
      <option value="Infra">Infra</option>
      <option value="Product">Product</option>
    </select>
    <button type="submit">Add Request</button>
  </form>
  <div class="list" id="list"></div>
  <script>
    const base = location.pathname.startsWith('/apps/training-votes') ? '/apps/training-votes' : '';
    async function load() {
      const r = await fetch(base + '/api/trainings');
      const d = await r.json();
      document.getElementById('list').innerHTML = d.items.map(i => `
        <div class="item">
          <div>
            <div><strong>${i.topic}</strong></div>
            <div class="meta">${i.category} · requested by ${i.requested_by}</div>
          </div>
          <button class="vote-btn" onclick="upvote(${i.id})">▲ ${i.votes}</button>
        </div>
      `).join('');
    }
    window.upvote = async (id) => {
      await fetch(base + '/api/trainings/vote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id })
      });
      load();
    };
    document.getElementById('add-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const topic = document.getElementById('topic').value.trim();
      const category = document.getElementById('category').value;
      if (!topic) return;
      await fetch(base + '/api/trainings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic, category })
      });
      document.getElementById('topic').value = '';
      load();
    });
    load();
  </script>
</body>
</html>"#;

impl Guest for Component {
    fn handle(request: IncomingRequest, response_out: ResponseOutparam) {
        let method = request.method();
        let path = request.path_with_query().unwrap_or_else(|| "/".to_string());
        let path = path.split('?').next().unwrap_or("/");
        let headers = request.headers().entries();
        let caller = headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("tailscale-user-login"))
            .and_then(|(_, v)| String::from_utf8(v.clone()).ok())
            .unwrap_or_else(|| "team@holon".to_string());
        let body = request.consume().map(read_body).unwrap_or_default();

        if path == "/healthz" {
            send(response_out, 200, "application/json", br#"{"status":"ok"}"#);
            return;
        }

        if path == "/api/trainings" || path == "/apps/training-votes/api/trainings" {
            if matches!(method, Method::Get) {
                let mut items = store().lock().unwrap().clone();
                items.sort_by(|a, b| b.votes.cmp(&a.votes));
                let bytes = serde_json::to_vec(&json!({ "items": items })).unwrap_or_default();
                send(response_out, 200, "application/json", &bytes);
                return;
            }
            if matches!(method, Method::Post) {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&body) {
                    let topic = v.get("topic").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
                    let category = v.get("category").and_then(|x| x.as_str()).unwrap_or("Engineering").to_string();
                    if !topic.is_empty() {
                        let mut list = store().lock().unwrap();
                        let id = list.iter().map(|i| i.id).max().unwrap_or(0) + 1;
                        list.push(TrainingItem { id, topic, category, requested_by: caller, votes: 1 });
                    }
                }
                send(response_out, 201, "application/json", br#"{"ok":true}"#);
                return;
            }
        }

        if path == "/api/trainings/vote" || path == "/apps/training-votes/api/trainings/vote" {
            if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&body) {
                if let Some(id) = v.get("id").and_then(|x| x.as_u64()) {
                    let mut list = store().lock().unwrap();
                    if let Some(item) = list.iter_mut().find(|i| i.id == id) {
                        item.votes += 1;
                    }
                }
            }
            send(response_out, 200, "application/json", br#"{"ok":true}"#);
            return;
        }

        send(response_out, 200, "text/html; charset=utf-8", INDEX_HTML.as_bytes());
    }
}

bindings::export!(Component with_types_in bindings);
