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
            "../../wit/datalake",
            "wit",
        ],
        world: "training:app/training-votes-app",
        generate_all,
    });
}

use bindings::exports::wasi::http::incoming_handler::Guest;
use bindings::holon::datalake::app_db;
use bindings::holon::datalake::types::{Param, SqlValue, Statement};
use bindings::wasi::http::types::{
    Fields, IncomingBody, IncomingRequest, Method, OutgoingBody, OutgoingResponse, ResponseOutparam,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Serialize, Deserialize)]
struct TrainingItem {
    id: i64,
    topic: String,
    category: String,
    requested_by: String,
    votes: i64,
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

fn as_i64(v: &SqlValue) -> i64 {
    match v {
        SqlValue::Int64(n) => *n,
        SqlValue::Float64(f) => *f as i64,
        SqlValue::Text(s) => s.parse().unwrap_or(0),
        _ => 0,
    }
}

fn as_str(v: &SqlValue) -> String {
    match v {
        SqlValue::Text(s) | SqlValue::Json(s) => s.clone(),
        SqlValue::Int64(n) => n.to_string(),
        SqlValue::Boolean(b) => b.to_string(),
        _ => String::new(),
    }
}

fn as_bool(v: &SqlValue) -> bool {
    match v {
        SqlValue::Boolean(b) => *b,
        SqlValue::Int64(n) => *n != 0,
        _ => false,
    }
}

fn load_items() -> Vec<TrainingItem> {
    const LIST_SQL: &str = "
        SELECT
            t.id,
            t.topic,
            t.category,
            t.requested_by,
            (t.base_votes + count(v.voter))::bigint AS votes,
            coalesce(bool_or(v.voter = current_setting('holon.caller', true)), false) AS voted
        FROM topics t
        LEFT JOIN topic_votes v ON v.topic_id = t.id
        GROUP BY t.id
        ORDER BY votes DESC, t.id DESC
    ";
    let mut rs = match app_db::query(LIST_SQL, &[], Some(200)) {
        Ok(r) => r,
        Err(_) => return Vec::new(),
    };
    if rs.rows.is_empty() {
        let seeds = [
            ("Wasm & WASI Component Model Deep Dive", "Engineering", "alice@holon", 14i64),
            ("PostgreSQL Performance & Indexing", "Data", "bob@holon", 11),
            ("Tailscale & Zero-Trust Networking", "Infra", "mark@holon.ts.net", 9),
            ("Rust Async & Tokio Patterns", "Engineering", "alice@holon", 7),
        ];
        let stmts: Vec<Statement> = seeds
            .into_iter()
            .map(|(topic, cat, req_by, votes)| Statement {
                sql: "INSERT INTO topics (topic, category, requested_by, base_votes) VALUES (:topic, :cat, :req_by, :votes)".to_string(),
                params: vec![
                    Param { name: "topic".into(), value: SqlValue::Text(topic.into()) },
                    Param { name: "cat".into(), value: SqlValue::Text(cat.into()) },
                    Param { name: "req_by".into(), value: SqlValue::Text(req_by.into()) },
                    Param { name: "votes".into(), value: SqlValue::Int64(votes) },
                ],
            })
            .collect();
        let _ = app_db::execute_batch(&stmts);
        rs = app_db::query(LIST_SQL, &[], Some(200)).unwrap_or(rs);
    }

    rs.rows
        .into_iter()
        .filter(|r| r.len() >= 6)
        .map(|r| TrainingItem {
            id: as_i64(&r[0]),
            topic: as_str(&r[1]),
            category: as_str(&r[2]),
            requested_by: as_str(&r[3]),
            votes: as_i64(&r[4]),
            voted: as_bool(&r[5]),
        })
        .collect()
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
  <div class="sub">Persisted via holon:datalake/app-db WIT contract (zero HTTP egress · app_training_votes.topics)</div>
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
        let body = request.consume().map(read_body).unwrap_or_default();

        if path == "/healthz" || path == "/apps/training-votes/healthz" {
            send(
                response_out,
                200,
                "application/json",
                br#"{"status":"ok","wit":"holon:datalake/app-db"}"#,
            );
            return;
        }

        if path == "/api/trainings" || path == "/apps/training-votes/api/trainings" {
            if matches!(method, Method::Get) {
                let items = load_items();
                let bytes = serde_json::to_vec(&json!({ "items": items })).unwrap_or_default();
                send(response_out, 200, "application/json", &bytes);
                return;
            }
            if matches!(method, Method::Post) {
                if let Ok(v) = serde_json::from_slice::<Value>(&body) {
                    let topic =
                        v.get("topic").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
                    let category = v
                        .get("category")
                        .and_then(|x| x.as_str())
                        .unwrap_or("Engineering")
                        .to_string();
                    if !topic.is_empty() {
                        let _ = app_db::execute(
                            "INSERT INTO topics (topic, category, requested_by, base_votes) \
                             VALUES (:topic, :cat, current_setting('holon.caller', true), 1)",
                            &[
                                Param { name: "topic".into(), value: SqlValue::Text(topic) },
                                Param { name: "cat".into(), value: SqlValue::Text(category) },
                            ],
                        );
                    }
                }
                send(response_out, 201, "application/json", br#"{"ok":true}"#);
                return;
            }
        }

        if path == "/api/trainings/vote" || path == "/apps/training-votes/api/trainings/vote" {
            if let Ok(v) = serde_json::from_slice::<Value>(&body) {
                if let Some(id) = v.get("id").and_then(|x| x.as_i64()) {
                    let _ = app_db::execute(
                        "WITH del AS ( \
                             DELETE FROM topic_votes \
                             WHERE topic_id = :id AND voter = current_setting('holon.caller', true) \
                             RETURNING 1 \
                         ) \
                         INSERT INTO topic_votes (topic_id, voter) \
                         SELECT :id, current_setting('holon.caller', true) \
                         WHERE NOT EXISTS (SELECT 1 FROM del)",
                        &[Param { name: "id".into(), value: SqlValue::Int64(id) }],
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
