use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, post},
    Json, Router,
};
use futures::stream::{self, Stream};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{convert::Infallible, net::SocketAddr, process::Command, sync::Arc};
use tokio::net::TcpListener;
use tokio::sync::broadcast;

#[derive(Clone)]
struct DatalakeState {
    database_url: Option<String>,
    events_tx: broadcast::Sender<String>,
}

#[derive(Deserialize)]
struct QueryRequest {
    _params: Option<Vec<(String, String)>>,
}

#[derive(Deserialize)]
struct ProposeViewRequest {
    name: String,
    sql: String,
    description: Option<String>,
}

fn caller_from_headers(headers: &HeaderMap) -> Option<String> {
    headers
        .get("tailscale-user-login")
        .or_else(|| headers.get("x-user-subject"))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn roles_from_headers(headers: &HeaderMap) -> Vec<String> {
    headers
        .get("x-user-roles")
        .or_else(|| headers.get("tailscale-tags"))
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(',').map(|r| r.trim().to_string()).filter(|r| !r.is_empty()).collect())
        .unwrap_or_else(|| vec!["member".to_string()])
}

fn is_view_allowed(roles: &[String], view_name: &str) -> bool {
    if roles.iter().any(|r| r == "admin" || r == "tag:eng" || r == "member") {
        return true;
    }
    if roles.iter().any(|r| r == "agent:digest") {
        return matches!(view_name, "upcoming_vacations" | "open_tasks");
    }
    false
}

fn sql_escape(s: &str) -> String {
    s.replace('\'', "''")
}

fn run_psql(db_url: &str, sql: &str) -> Result<String, String> {
    let out = Command::new("psql")
        .args([db_url, "-t", "-A", "-c", sql])
        .output()
        .map_err(|e| format!("psql exec failed: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn ensure_schema(db_url: &str) {
    let ddl = "
        CREATE TABLE IF NOT EXISTS datalake_records (
            id SERIAL PRIMARY KEY,
            app TEXT NOT NULL,
            owner TEXT NOT NULL,
            data JSONB NOT NULL,
            created_at TIMESTAMPTZ DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_datalake_records_app ON datalake_records (app);
        CREATE TABLE IF NOT EXISTS datalake_views (
            name TEXT PRIMARY KEY,
            sql_query TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            proposed_by TEXT NOT NULL,
            approved BOOLEAN NOT NULL DEFAULT false,
            created_at TIMESTAMPTZ DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS audit_log (
            id SERIAL PRIMARY KEY,
            actor TEXT NOT NULL,
            action TEXT NOT NULL,
            target TEXT NOT NULL,
            status TEXT NOT NULL,
            created_at TIMESTAMPTZ DEFAULT now()
        );
    ";
    let _ = run_psql(db_url, ddl);
}

fn write_audit(db_url: &str, actor: &str, action: &str, target: &str, status: &str) {
    let sql = format!(
        "INSERT INTO audit_log (actor, action, target, status) VALUES ('{}', '{}', '{}', '{}');",
        sql_escape(actor),
        sql_escape(action),
        sql_escape(target),
        sql_escape(status)
    );
    let _ = run_psql(db_url, &sql);
}

fn is_safe_readonly_sql(sql: &str) -> bool {
    let trimmed = sql.trim();
    let upper = trimmed.to_uppercase();
    if !upper.starts_with("SELECT ") || trimmed.contains(';') {
        return false;
    }
    const FORBIDDEN: &[&str] = &[
        "INSERT ",
        "UPDATE ",
        "DELETE ",
        "DROP ",
        "ALTER ",
        "TRUNCATE ",
        "CREATE ",
        "GRANT ",
        "REVOKE ",
    ];
    !FORBIDDEN.iter().any(|kw| upper.contains(kw))
}

async fn healthz() -> Json<Value> {
    Json(json!({ "status": "ok", "service": "comp-datalake", "backend": "postgresql" }))
}

async fn metadata(State(state): State<Arc<DatalakeState>>) -> Json<Value> {
    let mut views = vec![
        json!({ "name": "upcoming_vacations", "columns": ["user_login", "display_name", "start_date", "end_date"], "approved": true }),
        json!({ "name": "open_tasks", "columns": ["id", "title", "status", "assignee", "visibility"], "approved": true }),
        json!({ "name": "active_claude_sessions", "columns": ["session_id", "user_login", "repo", "started_at"], "approved": true }),
    ];
    if let Some(ref db_url) = state.database_url {
        let sql = "SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT name, description, approved FROM datalake_views WHERE approved = true ORDER BY name) t;";
        if let Ok(raw) = run_psql(db_url, sql) {
            if let Ok(Value::Array(custom)) = serde_json::from_str::<Value>(&raw) {
                views.extend(custom);
            }
        }
    }
    Json(json!({
        "backend": "postgresql",
        "wit": "analytics:query/reader@0.1.0",
        "views": views
    }))
}

async fn query_view(
    State(state): State<Arc<DatalakeState>>,
    Path(view_name): Path<String>,
    headers: HeaderMap,
    Json(_req): Json<QueryRequest>,
) -> (StatusCode, Json<Value>) {
    let Some(subject) = caller_from_headers(&headers) else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "missing caller identity (Tailscale-User-Login)" })),
        );
    };
    let roles = roles_from_headers(&headers);
    if !is_view_allowed(&roles, &view_name) {
        if let Some(ref db_url) = state.database_url {
            write_audit(db_url, &subject, "query_view", &view_name, "denied");
        }
        return (
            StatusCode::FORBIDDEN,
            Json(
                json!({ "error": format!("access denied to view '{view_name}' for roles {roles:?}") }),
            ),
        );
    }

    let Some(ref db_url) = state.database_url else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "DATABASE_URL not configured for comp-datalake" })),
        );
    };

    let safe_subject = sql_escape(&subject);
    let builtin_sql: Option<String> = match view_name.as_str() {
        "upcoming_vacations" => Some(
            "SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT user_login, display_name, start_date, end_date FROM vacations WHERE end_date >= CURRENT_DATE ORDER BY start_date LIMIT 50) t;".to_string(),
        ),
        "open_tasks" => Some(format!(
            "SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT id, title, status, assignee FROM tasks WHERE status != 'done' AND (assignee = '{safe_subject}' OR visibility = 'team') LIMIT 50) t;"
        )),
        "active_claude_sessions" => Some(format!(
            "SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT session_id, user_login, repo, started_at FROM claude_sessions WHERE active = true AND user_login = '{safe_subject}' LIMIT 20) t;"
        )),
        _ => None,
    };

    let sql = if let Some(q) = builtin_sql {
        q
    } else {
        let lookup = format!(
            "SELECT sql_query FROM datalake_views WHERE name = '{}' AND approved = true LIMIT 1;",
            sql_escape(&view_name)
        );
        match run_psql(db_url, &lookup) {
            Ok(q) if !q.is_empty() => {
                format!("SELECT coalesce(json_agg(t), '[]'::json) FROM ({q}) t;")
            }
            _ => {
                write_audit(db_url, &subject, "query_view", &view_name, "not_found");
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({ "error": format!("unknown or unapproved view: {view_name}") })),
                );
            }
        }
    };

    match run_psql(db_url, &sql) {
        Ok(raw) => {
            write_audit(db_url, &subject, "query_view", &view_name, "ok");
            let rows: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!([]));
            (StatusCode::OK, Json(json!({ "view": view_name, "subject": subject, "rows": rows })))
        }
        Err(err) => {
            write_audit(db_url, &subject, "query_view", &view_name, "error");
            (StatusCode::BAD_GATEWAY, Json(json!({ "error": err })))
        }
    }
}

async fn list_views(State(state): State<Arc<DatalakeState>>) -> (StatusCode, Json<Value>) {
    let Some(ref db_url) = state.database_url else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "DATABASE_URL not configured" })),
        );
    };
    let sql = "SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT name, sql_query, description, proposed_by, approved, created_at FROM datalake_views ORDER BY created_at DESC) t;";
    match run_psql(db_url, sql) {
        Ok(raw) => {
            let views: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!([]));
            (StatusCode::OK, Json(json!({ "views": views })))
        }
        Err(err) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": err }))),
    }
}

async fn propose_view(
    State(state): State<Arc<DatalakeState>>,
    headers: HeaderMap,
    Json(req): Json<ProposeViewRequest>,
) -> (StatusCode, Json<Value>) {
    let Some(ref db_url) = state.database_url else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "DATABASE_URL not configured" })),
        );
    };
    let name = req.name.trim();
    if name.is_empty()
        || !name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "view name must match [a-z0-9_]+" })),
        );
    }
    if !is_safe_readonly_sql(&req.sql) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "proposed SQL must be a single read-only SELECT statement" })),
        );
    }
    let actor = caller_from_headers(&headers).unwrap_or_else(|| "agent".to_string());
    let desc = req.description.unwrap_or_default();
    let sql = format!(
        "INSERT INTO datalake_views (name, sql_query, description, proposed_by, approved) \
         VALUES ('{}', '{}', '{}', '{}', false) \
         ON CONFLICT (name) DO UPDATE SET sql_query = EXCLUDED.sql_query, description = EXCLUDED.description, approved = false;",
        sql_escape(name),
        sql_escape(req.sql.trim()),
        sql_escape(&desc),
        sql_escape(&actor)
    );
    match run_psql(db_url, &sql) {
        Ok(_) => {
            write_audit(db_url, &actor, "propose_view", name, "pending");
            let _ =
                state.events_tx.send(json!({ "event": "view.proposed", "name": name }).to_string());
            (StatusCode::CREATED, Json(json!({ "ok": true, "name": name, "approved": false })))
        }
        Err(err) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": err }))),
    }
}

async fn approve_view(
    State(state): State<Arc<DatalakeState>>,
    Path(view_name): Path<String>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    let Some(ref db_url) = state.database_url else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "DATABASE_URL not configured" })),
        );
    };
    let actor = caller_from_headers(&headers).unwrap_or_else(|| "admin".to_string());
    let sql = format!(
        "UPDATE datalake_views SET approved = true WHERE name = '{}';",
        sql_escape(&view_name)
    );
    match run_psql(db_url, &sql) {
        Ok(_) => {
            write_audit(db_url, &actor, "approve_view", &view_name, "approved");
            let _ = state
                .events_tx
                .send(json!({ "event": "view.approved", "name": view_name }).to_string());
            (StatusCode::OK, Json(json!({ "ok": true, "name": view_name, "approved": true })))
        }
        Err(err) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": err }))),
    }
}

async fn list_audit(State(state): State<Arc<DatalakeState>>) -> (StatusCode, Json<Value>) {
    let Some(ref db_url) = state.database_url else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "DATABASE_URL not configured" })),
        );
    };
    let sql = "SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT id, actor, action, target, status, created_at FROM audit_log ORDER BY id DESC LIMIT 50) t;";
    match run_psql(db_url, sql) {
        Ok(raw) => {
            let entries: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!([]));
            (StatusCode::OK, Json(json!({ "audit": entries })))
        }
        Err(err) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": err }))),
    }
}

fn schema_for_app(slug: &str) -> String {
    let clean: String = slug
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '_' })
        .collect();
    format!("app_{clean}")
}

fn ensure_app_schema(db_url: &str, slug: &str, version: i32) -> Result<String, String> {
    let schema = schema_for_app(slug);
    let sql = format!(
        "CREATE SCHEMA IF NOT EXISTS {schema}; \
         CREATE TABLE IF NOT EXISTS {schema}.schema_versions (version INT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT now()); \
         INSERT INTO {schema}.schema_versions (version) VALUES ({version}) ON CONFLICT DO NOTHING; \
         CREATE TABLE IF NOT EXISTS {schema}.records ( \
             id SERIAL PRIMARY KEY, \
             version INT NOT NULL DEFAULT {version}, \
             kind TEXT NOT NULL DEFAULT 'default', \
             owner TEXT NOT NULL, \
             data JSONB NOT NULL, \
             created_at TIMESTAMPTZ DEFAULT now() \
         );"
    );
    run_psql(db_url, &sql)?;
    Ok(schema)
}

async fn provision_app_schema(
    State(state): State<Arc<DatalakeState>>,
    Path(app_slug): Path<String>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    let Some(ref db_url) = state.database_url else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "DATABASE_URL not configured" })),
        );
    };
    let actor = caller_from_headers(&headers).unwrap_or_else(|| "portal-runner".to_string());
    match ensure_app_schema(db_url, &app_slug, 1) {
        Ok(schema) => {
            write_audit(db_url, &actor, "provision_schema", &schema, "ok");
            (StatusCode::OK, Json(json!({ "ok": true, "schema": schema, "version": 1 })))
        }
        Err(err) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": err }))),
    }
}

async fn list_app_records(
    State(state): State<Arc<DatalakeState>>,
    Path(app_slug): Path<String>,
) -> (StatusCode, Json<Value>) {
    let Some(ref db_url) = state.database_url else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "DATABASE_URL not configured" })),
        );
    };
    let Ok(schema) = ensure_app_schema(db_url, &app_slug, 1) else {
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "failed to ensure app schema" })));
    };
    let sql = format!(
        "SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT id, version, kind, owner, data, created_at FROM {schema}.records ORDER BY id DESC LIMIT 100) t;"
    );
    match run_psql(db_url, &sql) {
        Ok(raw) => {
            let rows: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!([]));
            (StatusCode::OK, Json(json!({ "schema": schema, "records": rows })))
        }
        Err(err) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": err }))),
    }
}

async fn insert_app_record(
    State(state): State<Arc<DatalakeState>>,
    Path(app_slug): Path<String>,
    headers: HeaderMap,
    Json(data): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let Some(ref db_url) = state.database_url else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "DATABASE_URL not configured" })),
        );
    };
    let Ok(schema) = ensure_app_schema(db_url, &app_slug, 1) else {
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "failed to ensure app schema" })));
    };
    let owner = caller_from_headers(&headers).unwrap_or_else(|| "anonymous".to_string());
    let kind = data.get("kind").and_then(|v| v.as_str()).unwrap_or("default");
    let sql = format!(
        "INSERT INTO {schema}.records (version, kind, owner, data) VALUES (1, '{}', '{}', '{}'::jsonb) RETURNING id;",
        sql_escape(kind),
        sql_escape(&owner),
        sql_escape(&data.to_string())
    );
    match run_psql(db_url, &sql) {
        Ok(raw) => {
            write_audit(db_url, &owner, "insert_record", &schema, "ok");
            let _ = state.events_tx.send(
                json!({ "event": "record.created", "app": app_slug, "schema": schema, "owner": owner })
                    .to_string(),
            );
            (
                StatusCode::CREATED,
                Json(
                    json!({ "ok": true, "schema": schema, "id": raw.lines().last().unwrap_or("") }),
                ),
            )
        }
        Err(err) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": err }))),
    }
}

async fn sse_events(
    State(state): State<Arc<DatalakeState>>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = state.events_tx.subscribe();
    let stream = stream::unfold(rx, |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok(msg) => return Some((Ok(Event::default().data(msg)), rx)),
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    });
    Sse::new(stream).keep_alive(KeepAlive::default())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let database_url = std::env::var("DATABASE_URL").ok().filter(|s| !s.is_empty());
    if let Some(ref db_url) = database_url {
        ensure_schema(db_url);
    }
    let (events_tx, _) = broadcast::channel(128);
    let state = Arc::new(DatalakeState { database_url, events_tx });

    let app = Router::new()
        .route("/healthz", get(healthz))
        .route("/v1/metadata", get(metadata))
        .route("/v1/query/{view_name}", post(query_view))
        .route("/v1/views", get(list_views))
        .route("/v1/views/propose", post(propose_view))
        .route("/v1/views/{view_name}/approve", post(approve_view))
        .route("/v1/audit", get(list_audit))
        .route("/v1/events", get(sse_events))
        .route("/v1/app/{app_slug}/provision", post(provision_app_schema))
        .route("/v1/app/{app_slug}/records", get(list_app_records).post(insert_app_record))
        .with_state(state);

    let addr: SocketAddr = "127.0.0.1:8096".parse()?;
    let listener = TcpListener::bind(addr).await?;
    println!("comp-datalake listening on http://{addr}");
    axum::serve(listener, app).await?;
    Ok(())
}
