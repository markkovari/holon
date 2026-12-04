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
use bindings::wasi::http::outgoing_handler;
use bindings::wasi::http::types::{
    Fields, IncomingBody, IncomingRequest, Method, OutgoingBody, OutgoingRequest, OutgoingResponse,
    ResponseOutparam, Scheme,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Serialize, Deserialize)]
struct TrainingItem {
    id: u64,
    topic: String,
    category: String,
    requested_by: String,
    votes: u64,
    voted: bool,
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
    let _ = headers.set(&"cache-control".to_string(), &[b"no-store".to_vec()]);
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

fn datalake_request(method: Method, path: &str, caller: &str, body_bytes: &[u8]) -> (u16, Vec<u8>) {
    let headers = Fields::new();
    let _ = headers.set(&"content-type".to_string(), &[b"application/json".to_vec()]);
    let _ = headers.set(&"tailscale-user-login".to_string(), &[caller.as_bytes().to_vec()]);
    let req = OutgoingRequest::new(headers);
    let _ = req.set_method(&method);
    let _ = req.set_scheme(Some(&Scheme::Http));
    let _ = req.set_authority(Some("127.0.0.1:8096"));
    let _ = req.set_path_with_query(Some(path));
    if !body_bytes.is_empty() {
        if let Ok(b) = req.body() {
            if let Ok(s) = b.write() {
                for chunk in body_bytes.chunks(4096) {
                    let _ = s.blocking_write_and_flush(chunk);
                }
                drop(s);
            }
            let _ = OutgoingBody::finish(b, None);
        }
    }
    let Ok(fut) = outgoing_handler::handle(req, None) else { return (502, Vec::new()); };
    fut.subscribe().block();
    let Some(Ok(Ok(resp))) = fut.get() else { return (502, Vec::new()); };
    let status = resp.status();
    let bytes = resp.consume().map(read_body).unwrap_or_default();
    (status, bytes)
}

fn load_items(caller: &str) -> Vec<TrainingItem> {
    let (status, bytes) = datalake_request(Method::Get, "/v1/app/training-votes/records", caller, &[]);
    let mut records = if (200..300).contains(&status) {
        serde_json::from_slice::<Value>(&bytes)
            .ok()
            .and_then(|v| v.get("records").and_then(|r| r.as_array()).cloned())
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    if records.is_empty() {
        let seeds = [
            ("Wasm & WASI Component Model Deep Dive", "Engineering", "alice@holon", 14u64),
            ("PostgreSQL Performance & Indexing", "Data", "bob@holon", 11),
            ("Tailscale & Zero-Trust Networking", "Infra", "mark@holon.ts.net", 9),
            ("Rust Async & Tokio Patterns", "Engineering", "alice@holon", 7),
        ];
        for (topic, cat, req_by, votes) in seeds {
            let p = json!({ "kind": "topic", "topic": topic, "category": cat, "requested_by": req_by, "votes": votes });
            let _ = datalake_request(
                Method::Post,
                "/v1/app/training-votes/records",
                req_by,
                p.to_string().as_bytes(),
            );
        }
        let (_, b2) = datalake_request(Method::Get, "/v1/app/training-votes/records", caller, &[]);
        records = serde_json::from_slice::<Value>(&b2)
            .ok()
            .and_then(|v| v.get("records").and_then(|r| r.as_array()).cloned())
            .unwrap_or_default();
    }

    let mut topics: HashMap<u64, TrainingItem> = HashMap::new();
    let mut active_voters: HashSet<(u64, String)> = HashSet::new();

    for rec in records.iter().rev() {
        let rec_id = rec.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
        let data = rec.get("data").unwrap_or(&Value::Null);
        let kind = data.get("kind").and_then(|x| x.as_str()).unwrap_or("topic");
        if kind == "vote" {
            if let Some(tid) = data.get("topic_id").and_then(|x| x.as_u64()) {
                let voter = data
                    .get("voter")
                    .and_then(|x| x.as_str())
                    .or_else(|| rec.get("owner").and_then(|x| x.as_str()))
                    .unwrap_or("team@holon")
                    .to_string();
                let key = (tid, voter);
                if active_voters.contains(&key) {
                    active_voters.remove(&key);
                } else {
                    active_voters.insert(key);
                }
            }
        } else {
            let topic = data.get("topic").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if topic.is_empty() {
                continue;
            }
            let category = data.get("category").and_then(|x| x.as_str()).unwrap_or("Engineering").to_string();
            let requested_by = data
                .get("requested_by")
                .and_then(|x| x.as_str())
                .or_else(|| rec.get("owner").and_then(|x| x.as_str()))
                .unwrap_or("team@holon")
                .to_string();
            let base_votes = data.get("votes").and_then(|x| x.as_u64()).unwrap_or(1);
            topics.insert(
                rec_id,
                TrainingItem {
                    id: rec_id,
                    topic,
                    category,
                    requested_by,
                    votes: base_votes,
                    voted: false,
                },
            );
        }
    }

    let mut out: Vec<TrainingItem> = topics
        .into_values()
        .map(|mut item| {
            let extra = active_voters.iter().filter(|(tid, _)| *tid == item.id).count() as u64;
            item.votes += extra;
            item.voted = active_voters.contains(&(item.id, caller.to_string()));
            item
        })
        .collect();
    out.sort_by(|a, b| b.votes.cmp(&a.votes).then_with(|| a.id.cmp(&b.id)));
    out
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
    .vote-btn:hover, .vote-btn.voted { border-color: #58a6ff; color: #58a6ff; background: rgba(88,166,255,0.12); }
  </style>
</head>
<body>
  <h1>Training Needs &amp; Voting</h1>
  <div class="sub">Persisted in PostgreSQL (comp-datalake · app_training_votes.records)</div>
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
      document.getElementById('list').innerHTML = (d.items || []).map(i => `
        <div class="item">
          <div>
            <div><strong>${i.topic}</strong></div>
            <div class="meta">${i.category} · requested by ${i.requested_by}</div>
          </div>
          <button class="vote-btn ${i.voted ? 'voted' : ''}" onclick="upvote(${i.id})">▲ ${i.votes}</button>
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
                let items = load_items(&caller);
                let bytes = serde_json::to_vec(&json!({ "items": items })).unwrap_or_default();
                send(response_out, 200, "application/json", &bytes);
                return;
            }
            if matches!(method, Method::Post) {
                if let Ok(v) = serde_json::from_slice::<Value>(&body) {
                    let topic = v.get("topic").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
                    let category = v.get("category").and_then(|x| x.as_str()).unwrap_or("Engineering").to_string();
                    if !topic.is_empty() {
                        let p = json!({
                            "kind": "topic",
                            "topic": topic,
                            "category": category,
                            "requested_by": caller,
                            "votes": 1
                        });
                        let _ = datalake_request(
                            Method::Post,
                            "/v1/app/training-votes/records",
                            &caller,
                            p.to_string().as_bytes(),
                        );
                    }
                }
                send(response_out, 201, "application/json", br#"{"ok":true}"#);
                return;
            }
        }

        if path == "/api/trainings/vote" || path == "/apps/training-votes/api/trainings/vote" {
            if let Ok(v) = serde_json::from_slice::<Value>(&body) {
                if let Some(id) = v.get("id").and_then(|x| x.as_u64()) {
                    let p = json!({ "kind": "vote", "topic_id": id, "voter": caller });
                    let _ = datalake_request(
                        Method::Post,
                        "/v1/app/training-votes/records",
                        &caller,
                        p.to_string().as_bytes(),
                    );
                }
            }
            send(response_out, 200, "application/json", br#"{"ok":true}"#);
            return;
        }

        send(response_out, 200, "text/html; charset=utf-8", INDEX_HTML.as_bytes());
    }
}

bindings::export!(Component with_types_in bindings);
