use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{net::SocketAddr, process::Command, sync::Arc};
use tokio::net::TcpListener;

#[derive(Clone)]
struct DatalakeState {
    database_url: Option<String>,
}

#[derive(Deserialize)]
struct QueryRequest {
    _params: Option<Vec<(String, String)>>,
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

async fn healthz() -> Json<Value> {
    Json(json!({ "status": "ok", "service": "comp-datalake", "backend": "postgresql" }))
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
        return (
            StatusCode::FORBIDDEN,
            Json(
                json!({ "error": format!("access denied to view '{view_name}' for roles {roles:?}") }),
            ),
        );
    }

    let safe_subject = subject.replace('\'', "''");
    let sql = match view_name.as_str() {
        "upcoming_vacations" => format!(
            "SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT user_login, display_name, start_date, end_date FROM vacations WHERE end_date >= CURRENT_DATE ORDER BY start_date LIMIT 50) t;"
        ),
        "open_tasks" => format!(
            "SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT id, title, status, assignee FROM tasks WHERE status != 'done' AND (assignee = '{safe_subject}' OR visibility = 'team') LIMIT 50) t;"
        ),
        "active_claude_sessions" => format!(
            "SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT session_id, user_login, repo, started_at FROM claude_sessions WHERE active = true AND user_login = '{safe_subject}' LIMIT 20) t;"
        ),
        _ => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": format!("unknown view: {view_name}") })),
            );
        }
    };

    if let Some(ref db_url) = state.database_url {
        match run_psql(db_url, &sql) {
            Ok(raw) => {
                let rows: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!([]));
                return (
                    StatusCode::OK,
                    Json(json!({ "view": view_name, "subject": subject, "rows": rows })),
                );
            }
            Err(err) => {
                return (StatusCode::BAD_GATEWAY, Json(json!({ "error": err })));
            }
        }
    }

    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({ "error": "DATABASE_URL not configured for comp-datalake" })),
    )
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let database_url = std::env::var("DATABASE_URL").ok().filter(|s| !s.is_empty());
    let state = Arc::new(DatalakeState { database_url });

    let app = Router::new()
        .route("/healthz", get(healthz))
        .route("/v1/query/{view_name}", post(query_view))
        .with_state(state);

    let addr: SocketAddr = "127.0.0.1:8096".parse()?;
    let listener = TcpListener::bind(addr).await?;
    println!("comp-datalake listening on http://{addr}");
    axum::serve(listener, app).await?;
    Ok(())
}
