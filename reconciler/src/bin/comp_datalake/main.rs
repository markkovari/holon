mod cleanup;
mod clickhouse;
mod postgres;
mod sql_params;
mod types;

use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;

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
use tokio::net::TcpListener;
use tokio::sync::broadcast;

use crate::clickhouse::ClickHouseBackend;
use crate::postgres::PostgresBackend;
use crate::types::{
    CleanupOptions, DbError, EngineInfo, EngineKind, HostContext, MigrationSpec, Param, Statement,
};

#[derive(Clone)]
struct DatalakeState {
    pg: Option<PostgresBackend>,
    ch: Option<ClickHouseBackend>,
    events_tx: broadcast::Sender<String>,
}

impl DatalakeState {
    fn pg(&self) -> Result<&PostgresBackend, DbError> {
        self.pg.as_ref().ok_or_else(|| {
            DbError::Unavailable("DATABASE_URL not configured for comp-datalake".to_string())
        })
    }

    fn ch(&self) -> Result<&ClickHouseBackend, DbError> {
        self.ch.as_ref().ok_or_else(|| {
            DbError::Unavailable("CLICKHOUSE_URL not configured for comp-datalake".to_string())
        })
    }

    fn resolved_engine(&self, requested: Option<EngineKind>) -> Result<EngineKind, DbError> {
        match requested.unwrap_or(EngineKind::Postgres) {
            EngineKind::Postgres => Ok(EngineKind::Postgres),
            EngineKind::Clickhouse => Ok(EngineKind::Clickhouse),
            other => Err(DbError::Unsupported(format!(
                "engine '{other:?}' is not wired in this comp-datalake instance"
            ))),
        }
    }
}

fn rpc_err(err: DbError) -> (StatusCode, Json<Value>) {
    (err.status_code(), Json(json!({ "error": err })))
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

#[derive(Deserialize)]
struct QueryRequest {
    #[serde(default)]
    params: Vec<Param>,
    max_rows: Option<u32>,
}

#[derive(Deserialize)]
struct ProposeViewRequest {
    name: String,
    sql: String,
    description: Option<String>,
    #[serde(default)]
    allowed_roles: Vec<String>,
}

#[derive(Deserialize)]
struct MigrateBody {
    migrations: Vec<MigrationSpec>,
    #[serde(default)]
    dry_run: bool,
    #[serde(default)]
    allow_destructive: bool,
    engine: Option<EngineKind>,
}

#[derive(Deserialize)]
struct PurgeBody {
    confirm_slug: String,
}

#[derive(Deserialize)]
struct RpcEngineInfoReq {
    ctx: HostContext,
}

#[derive(Deserialize)]
struct RpcSqlReq {
    ctx: HostContext,
    sql: String,
    #[serde(default)]
    params: Vec<Param>,
    max_rows: Option<u32>,
}

#[derive(Deserialize)]
struct RpcBatchReq {
    ctx: HostContext,
    stmts: Vec<Statement>,
}

#[derive(Deserialize)]
struct RpcPutRecordReq {
    ctx: HostContext,
    kind: String,
    data_json: String,
}

#[derive(Deserialize)]
struct RpcListRecordsReq {
    ctx: HostContext,
    kind: Option<String>,
    limit: Option<u32>,
    before_id: Option<i64>,
}

#[derive(Deserialize)]
struct RpcDeleteRecordReq {
    ctx: HostContext,
    id: i64,
}

#[derive(Deserialize)]
struct RpcQueryViewReq {
    ctx: HostContext,
    view_name: String,
    #[serde(default)]
    params: Vec<Param>,
    max_rows: Option<u32>,
}

#[derive(Deserialize)]
struct RpcAdminSlugReq {
    ctx: HostContext,
    slug: String,
    confirm_slug: Option<String>,
}

#[derive(Deserialize)]
struct RpcAdminMigrateReq {
    ctx: HostContext,
    slug: String,
    migrations: Vec<MigrationSpec>,
    dry_run: bool,
    allow_destructive: bool,
}

#[derive(Deserialize)]
struct RpcAdminViewReq {
    ctx: HostContext,
    name: String,
    sql: Option<String>,
    description: Option<String>,
    #[serde(default)]
    allowed_roles: Vec<String>,
}

#[derive(Deserialize)]
struct RpcAdminAuditReq {
    limit: Option<u32>,
}

#[derive(Deserialize)]
struct RpcAdminCleanupReq {
    ctx: HostContext,
    opts: CleanupOptions,
}

async fn healthz(State(state): State<Arc<DatalakeState>>) -> Json<Value> {
    let mut engines = Vec::new();
    if state.pg.is_some() {
        engines.push("postgres");
    }
    if state.ch.is_some() {
        engines.push("clickhouse");
    }
    Json(json!({
        "status": "ok",
        "service": "comp-datalake",
        "backend": "postgresql",
        "engines": engines,
    }))
}

async fn metadata_doc(state: &DatalakeState) -> Value {
    let mut views = vec![
        json!({ "name": "upcoming_vacations", "columns": ["user_login", "display_name", "start_date", "end_date"], "approved": true }),
        json!({ "name": "open_tasks", "columns": ["id", "title", "status", "assignee", "visibility"], "approved": true }),
        json!({ "name": "active_claude_sessions", "columns": ["session_id", "user_login", "repo", "started_at"], "approved": true }),
    ];
    let mut app_schemas = Vec::new();
    if let Some(ref pg) = state.pg {
        if let Ok(custom) = pg.list_views().await {
            for v in custom.into_iter().filter(|v| v.approved) {
                views.push(json!({
                    "name": v.name,
                    "description": v.description,
                    "allowed_roles": v.allowed_roles,
                    "approved": v.approved
                }));
            }
        }
        app_schemas = pg.list_app_schemas().await;
    }
    json!({
        "backend": "postgresql",
        "clickhouse_enabled": state.ch.is_some(),
        "wit": ["holon:datalake/app-db@0.1.0", "holon:datalake/admin@0.1.0", "analytics:query/reader@0.2.0"],
        "views": views,
        "app_schemas": app_schemas,
        "schema_columns": ["id", "version", "kind", "owner", "data", "created_at"]
    })
}

async fn metadata(State(state): State<Arc<DatalakeState>>) -> Json<Value> {
    Json(metadata_doc(&state).await)
}

async fn query_view_http(
    State(state): State<Arc<DatalakeState>>,
    Path(view_name): Path<String>,
    headers: HeaderMap,
    Json(req): Json<QueryRequest>,
) -> (StatusCode, Json<Value>) {
    let Some(subject) = caller_from_headers(&headers) else {
        return rpc_err(DbError::Unauthorized);
    };
    let roles = roles_from_headers(&headers);
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    match pg.query_view(&subject, &roles, &view_name, &req.params, req.max_rows).await {
        Ok(rs) => {
            let rows_json: Vec<Value> = rs
                .rows
                .iter()
                .map(|row| {
                    let mut obj = serde_json::Map::new();
                    for (col, val) in rs.columns.iter().zip(row.iter()) {
                        obj.insert(col.clone(), sql_val_to_plain_json(val));
                    }
                    Value::Object(obj)
                })
                .collect();
            (
                StatusCode::OK,
                Json(json!({
                    "view": view_name,
                    "subject": subject,
                    "rows": rows_json,
                    "truncated": rs.truncated,
                })),
            )
        }
        Err(e) => rpc_err(e),
    }
}

async fn list_views_http(State(state): State<Arc<DatalakeState>>) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    match pg.list_views().await {
        Ok(views) => (StatusCode::OK, Json(json!({ "views": views }))),
        Err(e) => rpc_err(e),
    }
}

async fn propose_view_http(
    State(state): State<Arc<DatalakeState>>,
    headers: HeaderMap,
    Json(req): Json<ProposeViewRequest>,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let actor = caller_from_headers(&headers).unwrap_or_else(|| "agent".to_string());
    match pg
        .propose_view(
            &actor,
            &req.name,
            &req.sql,
            req.description.as_deref().unwrap_or(""),
            &req.allowed_roles,
        )
        .await
    {
        Ok(v) => {
            let _ = state
                .events_tx
                .send(json!({ "event": "view.proposed", "name": v.name }).to_string());
            (
                StatusCode::CREATED,
                Json(json!({ "ok": true, "name": v.name, "approved": v.approved })),
            )
        }
        Err(e) => rpc_err(e),
    }
}

async fn approve_view_http(
    State(state): State<Arc<DatalakeState>>,
    Path(view_name): Path<String>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let actor = caller_from_headers(&headers).unwrap_or_else(|| "admin".to_string());
    match pg.approve_view(&actor, &view_name).await {
        Ok(v) => {
            let _ = state
                .events_tx
                .send(json!({ "event": "view.approved", "name": v.name }).to_string());
            (StatusCode::OK, Json(json!({ "ok": true, "name": v.name, "approved": v.approved })))
        }
        Err(e) => rpc_err(e),
    }
}

async fn list_audit_http(State(state): State<Arc<DatalakeState>>) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    match pg.list_audit(50).await {
        Ok(audit) => (StatusCode::OK, Json(json!({ "audit": audit }))),
        Err(e) => rpc_err(e),
    }
}

async fn provision_app_schema_http(
    State(state): State<Arc<DatalakeState>>,
    Path(app_slug): Path<String>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let actor = caller_from_headers(&headers).unwrap_or_else(|| "portal-runner".to_string());
    match pg.ensure_app(&app_slug).await {
        Ok(schema) => {
            pg.write_audit(&actor, "provision_schema", &schema, "ok").await;
            (StatusCode::OK, Json(json!({ "ok": true, "schema": schema, "version": 1 })))
        }
        Err(e) => rpc_err(e),
    }
}

async fn list_app_records_http(
    State(state): State<Arc<DatalakeState>>,
    Path(app_slug): Path<String>,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let schema = match pg.ensure_app(&app_slug).await {
        Ok(s) => s,
        Err(e) => return rpc_err(e),
    };
    match pg.list_records(&app_slug, "portal-http", None, Some(1000), None).await {
        Ok(recs) => {
            let rows: Vec<Value> = recs
                .into_iter()
                .map(|r| {
                    let data: Value = serde_json::from_str(&r.data_json).unwrap_or(Value::Null);
                    json!({
                        "id": r.id,
                        "version": r.version,
                        "kind": r.kind,
                        "owner": r.owner,
                        "data": data,
                        "created_at": r.created_at,
                    })
                })
                .collect();
            (StatusCode::OK, Json(json!({ "schema": schema, "records": rows })))
        }
        Err(e) => rpc_err(e),
    }
}

async fn insert_app_record_http(
    State(state): State<Arc<DatalakeState>>,
    Path(app_slug): Path<String>,
    headers: HeaderMap,
    Json(data): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let owner = caller_from_headers(&headers).unwrap_or_else(|| "anonymous".to_string());
    let kind = data.get("kind").and_then(|v| v.as_str()).unwrap_or("default").to_string();
    match pg.put_record(&app_slug, &owner, &kind, &data.to_string()).await {
        Ok(rec) => {
            let schema = sql_params::schema_for_app(&app_slug).unwrap_or_default();
            pg.write_audit(&owner, "insert_record", &schema, "ok").await;
            let _ = state.events_tx.send(
                json!({ "event": "record.created", "app": app_slug, "schema": schema, "owner": owner })
                    .to_string(),
            );
            (
                StatusCode::CREATED,
                Json(json!({ "ok": true, "schema": schema, "id": rec.id.to_string() })),
            )
        }
        Err(e) => rpc_err(e),
    }
}

async fn migrate_app_http(
    State(state): State<Arc<DatalakeState>>,
    Path(app_slug): Path<String>,
    headers: HeaderMap,
    Json(req): Json<MigrateBody>,
) -> (StatusCode, Json<Value>) {
    let actor = caller_from_headers(&headers).unwrap_or_else(|| "portal-runner".to_string());
    let eng = match state.resolved_engine(req.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let res = match eng {
        EngineKind::Postgres => match state.pg() {
            Ok(pg) => {
                pg.migrate_app(
                    &actor,
                    &app_slug,
                    &req.migrations,
                    req.dry_run,
                    req.allow_destructive,
                    &cleanup::snapshot_dir(),
                )
                .await
            }
            Err(e) => Err(e),
        },
        EngineKind::Clickhouse => match state.ch() {
            Ok(ch) => {
                ch.migrate_app(&app_slug, &req.migrations, req.dry_run, req.allow_destructive).await
            }
            Err(e) => Err(e),
        },
        _ => unreachable!(),
    };
    match res {
        Ok(r) => (StatusCode::OK, Json(json!(r))),
        Err(e) => rpc_err(e),
    }
}

async fn inspect_schema_http(
    State(state): State<Arc<DatalakeState>>,
    Path(app_slug): Path<String>,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    match pg.inspect_schema(&app_slug).await {
        Ok(i) => (StatusCode::OK, Json(json!(i))),
        Err(e) => rpc_err(e),
    }
}

async fn archive_app_http(
    State(state): State<Arc<DatalakeState>>,
    Path(app_slug): Path<String>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let actor = caller_from_headers(&headers).unwrap_or_else(|| "admin".to_string());
    match pg.archive_app(&actor, &app_slug, &cleanup::snapshot_dir()).await {
        Ok(s) => (StatusCode::OK, Json(json!(s))),
        Err(e) => rpc_err(e),
    }
}

async fn purge_app_http(
    State(state): State<Arc<DatalakeState>>,
    Path(app_slug): Path<String>,
    headers: HeaderMap,
    Json(body): Json<PurgeBody>,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let actor = caller_from_headers(&headers).unwrap_or_else(|| "admin".to_string());
    match pg.purge_app(&actor, &app_slug, &body.confirm_slug, &cleanup::snapshot_dir()).await {
        Ok(s) => (StatusCode::OK, Json(json!(s))),
        Err(e) => rpc_err(e),
    }
}

async fn cleanup_http(
    State(state): State<Arc<DatalakeState>>,
    headers: HeaderMap,
    Json(opts): Json<CleanupOptions>,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let actor = caller_from_headers(&headers).unwrap_or_else(|| "admin".to_string());
    let slugs = cleanup::active_app_slugs_from_disk();
    match pg.cleanup(&actor, &opts, &slugs, &cleanup::snapshot_dir()).await {
        Ok(mut rep) => {
            if let Some(ref ch) = state.ch {
                if let Ok(ch_rep) = ch.cleanup_stages(opts.dry_run).await {
                    rep.dropped_stages.extend(ch_rep.dropped_stages);
                }
            }
            (StatusCode::OK, Json(json!(rep)))
        }
        Err(e) => rpc_err(e),
    }
}

// ── Internal WIT Broker RPC Endpoints (called by holon-host) ──────────────────

async fn rpc_engine_info(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcEngineInfoReq>,
) -> (StatusCode, Json<Value>) {
    let eng = match state.resolved_engine(req.ctx.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let info: Result<EngineInfo, DbError> = match eng {
        EngineKind::Postgres => state.pg().map(PostgresBackend::engine_info),
        EngineKind::Clickhouse => state.ch().map(ClickHouseBackend::engine_info),
        _ => unreachable!(),
    };
    match info {
        Ok(i) => (StatusCode::OK, Json(json!(i))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_app_query(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcSqlReq>,
) -> (StatusCode, Json<Value>) {
    let Some(caller) = req.ctx.caller.as_deref().filter(|s| !s.is_empty()) else {
        return rpc_err(DbError::Unauthorized);
    };
    let eng = match state.resolved_engine(req.ctx.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let res = match eng {
        EngineKind::Postgres => match state.pg() {
            Ok(pg) => {
                pg.query(&req.ctx.app_slug, caller, &req.sql, &req.params, req.max_rows).await
            }
            Err(e) => Err(e),
        },
        EngineKind::Clickhouse => match state.ch() {
            Ok(ch) => ch.query(&req.ctx.app_slug, &req.sql, &req.params, req.max_rows).await,
            Err(e) => Err(e),
        },
        _ => unreachable!(),
    };
    match res {
        Ok(rs) => (StatusCode::OK, Json(json!(rs))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_app_execute(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcSqlReq>,
) -> (StatusCode, Json<Value>) {
    let Some(caller) = req.ctx.caller.as_deref().filter(|s| !s.is_empty()) else {
        return rpc_err(DbError::Unauthorized);
    };
    let eng = match state.resolved_engine(req.ctx.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let res = match eng {
        EngineKind::Postgres => match state.pg() {
            Ok(pg) => pg.execute(&req.ctx.app_slug, caller, &req.sql, &req.params).await,
            Err(e) => Err(e),
        },
        EngineKind::Clickhouse => match state.ch() {
            Ok(ch) => ch.execute(&req.ctx.app_slug, &req.sql, &req.params).await,
            Err(e) => Err(e),
        },
        _ => unreachable!(),
    };
    match res {
        Ok(rs) => (StatusCode::OK, Json(json!(rs))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_app_execute_batch(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcBatchReq>,
) -> (StatusCode, Json<Value>) {
    let Some(caller) = req.ctx.caller.as_deref().filter(|s| !s.is_empty()) else {
        return rpc_err(DbError::Unauthorized);
    };
    let eng = match state.resolved_engine(req.ctx.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let res = match eng {
        EngineKind::Postgres => match state.pg() {
            Ok(pg) => pg.execute_batch(&req.ctx.app_slug, caller, &req.stmts).await,
            Err(e) => Err(e),
        },
        EngineKind::Clickhouse => Err(DbError::Unsupported(
            "ClickHouse does not support multi-statement OLTP transactions".to_string(),
        )),
        _ => unreachable!(),
    };
    match res {
        Ok(r) => (StatusCode::OK, Json(json!(r))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_app_explain(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcSqlReq>,
) -> (StatusCode, Json<Value>) {
    let Some(caller) = req.ctx.caller.as_deref().filter(|s| !s.is_empty()) else {
        return rpc_err(DbError::Unauthorized);
    };
    let eng = match state.resolved_engine(req.ctx.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let res = match eng {
        EngineKind::Postgres => match state.pg() {
            Ok(pg) => pg.explain(&req.ctx.app_slug, caller, &req.sql, &req.params).await,
            Err(e) => Err(e),
        },
        EngineKind::Clickhouse => match state.ch() {
            Ok(ch) => ch.explain(&req.ctx.app_slug, &req.sql, &req.params).await,
            Err(e) => Err(e),
        },
        _ => unreachable!(),
    };
    match res {
        Ok(plan) => (StatusCode::OK, Json(json!({ "plan": plan }))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_app_put_record(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcPutRecordReq>,
) -> (StatusCode, Json<Value>) {
    let Some(caller) = req.ctx.caller.as_deref().filter(|s| !s.is_empty()) else {
        return rpc_err(DbError::Unauthorized);
    };
    let eng = match state.resolved_engine(req.ctx.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let res = match eng {
        EngineKind::Postgres => match state.pg() {
            Ok(pg) => {
                let r = pg.put_record(&req.ctx.app_slug, caller, &req.kind, &req.data_json).await;
                if r.is_ok() {
                    pg.write_audit(caller, "insert_record", &req.ctx.app_slug, "ok").await;
                    let _ = state.events_tx.send(
                        json!({ "event": "record.created", "app": req.ctx.app_slug, "owner": caller })
                            .to_string(),
                    );
                }
                r
            }
            Err(e) => Err(e),
        },
        EngineKind::Clickhouse => match state.ch() {
            Ok(ch) => ch.put_record(&req.ctx.app_slug, caller, &req.kind, &req.data_json).await,
            Err(e) => Err(e),
        },
        _ => unreachable!(),
    };
    match res {
        Ok(r) => (StatusCode::OK, Json(json!(r))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_app_list_records(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcListRecordsReq>,
) -> (StatusCode, Json<Value>) {
    let Some(caller) = req.ctx.caller.as_deref().filter(|s| !s.is_empty()) else {
        return rpc_err(DbError::Unauthorized);
    };
    let eng = match state.resolved_engine(req.ctx.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let res = match eng {
        EngineKind::Postgres => match state.pg() {
            Ok(pg) => {
                pg.list_records(
                    &req.ctx.app_slug,
                    caller,
                    req.kind.as_deref(),
                    req.limit,
                    req.before_id,
                )
                .await
            }
            Err(e) => Err(e),
        },
        EngineKind::Clickhouse => match state.ch() {
            Ok(ch) => {
                ch.list_records(&req.ctx.app_slug, req.kind.as_deref(), req.limit, req.before_id)
                    .await
            }
            Err(e) => Err(e),
        },
        _ => unreachable!(),
    };
    match res {
        Ok(r) => (StatusCode::OK, Json(json!(r))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_app_delete_record(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcDeleteRecordReq>,
) -> (StatusCode, Json<Value>) {
    let Some(caller) = req.ctx.caller.as_deref().filter(|s| !s.is_empty()) else {
        return rpc_err(DbError::Unauthorized);
    };
    let eng = match state.resolved_engine(req.ctx.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let res = match eng {
        EngineKind::Postgres => match state.pg() {
            Ok(pg) => pg.delete_record(&req.ctx.app_slug, caller, req.id).await,
            Err(e) => Err(e),
        },
        EngineKind::Clickhouse => Err(DbError::Unsupported(
            "ClickHouse requires async ALTER TABLE DELETE; use SQL mutation directly".to_string(),
        )),
        _ => unreachable!(),
    };
    match res {
        Ok(deleted) => (StatusCode::OK, Json(json!({ "deleted": deleted }))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_query_view(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcQueryViewReq>,
) -> (StatusCode, Json<Value>) {
    let Some(caller) = req.ctx.caller.as_deref().filter(|s| !s.is_empty()) else {
        return rpc_err(DbError::Unauthorized);
    };
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let roles = if req.ctx.roles.is_empty() { vec!["member".to_string()] } else { req.ctx.roles };
    match pg.query_view(caller, &roles, &req.view_name, &req.params, req.max_rows).await {
        Ok(rs) => (StatusCode::OK, Json(json!(rs))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_admin_metadata(State(state): State<Arc<DatalakeState>>) -> (StatusCode, Json<Value>) {
    (StatusCode::OK, Json(json!({ "metadata_json": metadata_doc(&state).await.to_string() })))
}

async fn rpc_admin_list_views(
    State(state): State<Arc<DatalakeState>>,
) -> (StatusCode, Json<Value>) {
    match state.pg() {
        Ok(pg) => match pg.list_views().await {
            Ok(v) => (StatusCode::OK, Json(json!(v))),
            Err(e) => rpc_err(e),
        },
        Err(e) => rpc_err(e),
    }
}

async fn rpc_admin_propose_view(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcAdminViewReq>,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let actor = req.ctx.caller.as_deref().unwrap_or("portal");
    match pg
        .propose_view(
            actor,
            &req.name,
            req.sql.as_deref().unwrap_or(""),
            req.description.as_deref().unwrap_or(""),
            &req.allowed_roles,
        )
        .await
    {
        Ok(v) => (StatusCode::OK, Json(json!(v))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_admin_approve_view(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcAdminViewReq>,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let actor = req.ctx.caller.as_deref().unwrap_or("admin");
    match pg.approve_view(actor, &req.name).await {
        Ok(v) => (StatusCode::OK, Json(json!(v))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_admin_list_audit(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcAdminAuditReq>,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    match pg.list_audit(req.limit.unwrap_or(50)).await {
        Ok(a) => (StatusCode::OK, Json(json!(a))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_admin_migrate(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcAdminMigrateReq>,
) -> (StatusCode, Json<Value>) {
    let actor = req.ctx.caller.as_deref().unwrap_or("portal-admin");
    let eng = match state.resolved_engine(req.ctx.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let res = match eng {
        EngineKind::Postgres => match state.pg() {
            Ok(pg) => {
                pg.migrate_app(
                    actor,
                    &req.slug,
                    &req.migrations,
                    req.dry_run,
                    req.allow_destructive,
                    &cleanup::snapshot_dir(),
                )
                .await
            }
            Err(e) => Err(e),
        },
        EngineKind::Clickhouse => match state.ch() {
            Ok(ch) => {
                ch.migrate_app(&req.slug, &req.migrations, req.dry_run, req.allow_destructive).await
            }
            Err(e) => Err(e),
        },
        _ => unreachable!(),
    };
    match res {
        Ok(r) => (StatusCode::OK, Json(json!(r))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_admin_inspect(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcAdminSlugReq>,
) -> (StatusCode, Json<Value>) {
    let eng = match state.resolved_engine(req.ctx.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let res = match eng {
        EngineKind::Postgres => match state.pg() {
            Ok(pg) => pg.inspect_schema(&req.slug).await,
            Err(e) => Err(e),
        },
        EngineKind::Clickhouse => match state.ch() {
            Ok(ch) => ch.inspect_schema(&req.slug).await,
            Err(e) => Err(e),
        },
        _ => unreachable!(),
    };
    match res {
        Ok(i) => (StatusCode::OK, Json(json!(i))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_admin_archive(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcAdminSlugReq>,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let actor = req.ctx.caller.as_deref().unwrap_or("admin");
    match pg.archive_app(actor, &req.slug, &cleanup::snapshot_dir()).await {
        Ok(s) => (StatusCode::OK, Json(json!(s))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_admin_purge(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcAdminSlugReq>,
) -> (StatusCode, Json<Value>) {
    let eng = match state.resolved_engine(req.ctx.engine) {
        Ok(e) => e,
        Err(e) => return rpc_err(e),
    };
    let confirm = req.confirm_slug.unwrap_or_default();
    let res = match eng {
        EngineKind::Postgres => match state.pg() {
            Ok(pg) => {
                let actor = req.ctx.caller.as_deref().unwrap_or("admin");
                pg.purge_app(actor, &req.slug, &confirm, &cleanup::snapshot_dir()).await
            }
            Err(e) => Err(e),
        },
        EngineKind::Clickhouse => match state.ch() {
            Ok(ch) => {
                if req.slug != confirm {
                    Err(DbError::InvalidQuery("confirm_slug must match slug".to_string()))
                } else {
                    match ch.snapshot_database(&req.slug, &cleanup::snapshot_dir()).await {
                        Ok(snap) => ch.drop_database(&snap.schema).await.map(|()| snap),
                        Err(e) => Err(e),
                    }
                }
            }
            Err(e) => Err(e),
        },
        _ => unreachable!(),
    };
    match res {
        Ok(s) => (StatusCode::OK, Json(json!(s))),
        Err(e) => rpc_err(e),
    }
}

async fn rpc_admin_cleanup(
    State(state): State<Arc<DatalakeState>>,
    Json(req): Json<RpcAdminCleanupReq>,
) -> (StatusCode, Json<Value>) {
    let pg = match state.pg() {
        Ok(p) => p,
        Err(e) => return rpc_err(e),
    };
    let actor = req.ctx.caller.as_deref().unwrap_or("admin");
    let slugs = cleanup::active_app_slugs_from_disk();
    match pg.cleanup(actor, &req.opts, &slugs, &cleanup::snapshot_dir()).await {
        Ok(mut rep) => {
            if let Some(ref ch) = state.ch {
                if let Ok(ch_rep) = ch.cleanup_stages(req.opts.dry_run).await {
                    rep.dropped_stages.extend(ch_rep.dropped_stages);
                }
            }
            (StatusCode::OK, Json(json!(rep)))
        }
        Err(e) => rpc_err(e),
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

fn sql_val_to_plain_json(v: &types::SqlValue) -> Value {
    match v {
        types::SqlValue::Null => Value::Null,
        types::SqlValue::Boolean(b) => Value::Bool(*b),
        types::SqlValue::Int64(n) => json!(n),
        types::SqlValue::Float64(f) => json!(f),
        types::SqlValue::Text(s) => Value::String(s.clone()),
        types::SqlValue::Json(s) => {
            serde_json::from_str(s).unwrap_or_else(|_| Value::String(s.clone()))
        }
        types::SqlValue::Bytes(b) => Value::String(String::from_utf8_lossy(b).to_string()),
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let database_url = std::env::var("DATABASE_URL").ok().filter(|s| !s.is_empty());
    let pg = match database_url {
        Some(ref db_url) => match PostgresBackend::connect(db_url).await {
            Ok(backend) => {
                eprintln!(
                    "comp-datalake: postgresql pool ready (isolated_runtime_role={})",
                    backend.uses_isolated_runtime_role
                );
                Some(backend)
            }
            Err(err) => {
                eprintln!("comp-datalake: postgresql unavailable at boot: {err}");
                None
            }
        },
        None => None,
    };
    let ch = ClickHouseBackend::from_env();
    if let Some(ref c) = ch {
        eprintln!("comp-datalake: clickhouse backend configured at {}", c.base_url);
    }

    let (events_tx, _) = broadcast::channel(128);
    let state = Arc::new(DatalakeState { pg, ch, events_tx });

    // Background retention & staging cleanup sweep every 15 minutes
    {
        let bg_state = state.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(std::time::Duration::from_secs(900));
            tick.tick().await;
            loop {
                tick.tick().await;
                let opts = CleanupOptions {
                    dry_run: false,
                    stage_ttl_secs: Some(3600),
                    audit_retention_days: Some(30),
                    archive_unreferenced: false,
                };
                if let Some(ref pg) = bg_state.pg {
                    let slugs = cleanup::active_app_slugs_from_disk();
                    let _ = pg.cleanup("system:gc", &opts, &slugs, &cleanup::snapshot_dir()).await;
                }
                if let Some(ref ch) = bg_state.ch {
                    let _ = ch.cleanup_stages(false).await;
                }
            }
        });
    }

    let app = Router::new()
        .route("/healthz", get(healthz))
        .route("/v1/metadata", get(metadata))
        .route("/v1/query/{view_name}", post(query_view_http))
        .route("/v1/views", get(list_views_http))
        .route("/v1/views/propose", post(propose_view_http))
        .route("/v1/views/{view_name}/approve", post(approve_view_http))
        .route("/v1/audit", get(list_audit_http))
        .route("/v1/events", get(sse_events))
        .route("/v1/app/{app_slug}/provision", post(provision_app_schema_http))
        .route(
            "/v1/app/{app_slug}/records",
            get(list_app_records_http).post(insert_app_record_http),
        )
        .route("/v1/app/{app_slug}/migrate", post(migrate_app_http))
        .route("/v1/app/{app_slug}/inspect", get(inspect_schema_http))
        .route("/v1/app/{app_slug}/archive", post(archive_app_http))
        .route("/v1/app/{app_slug}/purge", post(purge_app_http))
        .route("/v1/cleanup", post(cleanup_http))
        // Internal WIT broker RPC routes
        .route("/v1/rpc/app-db/engine-info", post(rpc_engine_info))
        .route("/v1/rpc/app-db/query", post(rpc_app_query))
        .route("/v1/rpc/app-db/execute", post(rpc_app_execute))
        .route("/v1/rpc/app-db/execute-batch", post(rpc_app_execute_batch))
        .route("/v1/rpc/app-db/explain", post(rpc_app_explain))
        .route("/v1/rpc/app-db/put-record", post(rpc_app_put_record))
        .route("/v1/rpc/app-db/list-records", post(rpc_app_list_records))
        .route("/v1/rpc/app-db/delete-record", post(rpc_app_delete_record))
        .route("/v1/rpc/query-view", post(rpc_query_view))
        .route("/v1/rpc/admin/metadata-json", post(rpc_admin_metadata))
        .route("/v1/rpc/admin/list-views", post(rpc_admin_list_views))
        .route("/v1/rpc/admin/propose-view", post(rpc_admin_propose_view))
        .route("/v1/rpc/admin/approve-view", post(rpc_admin_approve_view))
        .route("/v1/rpc/admin/list-audit", post(rpc_admin_list_audit))
        .route("/v1/rpc/admin/migrate-app", post(rpc_admin_migrate))
        .route("/v1/rpc/admin/inspect-schema", post(rpc_admin_inspect))
        .route("/v1/rpc/admin/archive-app", post(rpc_admin_archive))
        .route("/v1/rpc/admin/purge-app", post(rpc_admin_purge))
        .route("/v1/rpc/admin/cleanup", post(rpc_admin_cleanup))
        .with_state(state);

    let addr: SocketAddr = std::env::var("DATALAKE_ADDR")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or_else(|| "127.0.0.1:8096".parse().expect("valid socket addr"));
    let listener = TcpListener::bind(addr).await?;
    println!("comp-datalake listening on http://{addr}");
    axum::serve(listener, app).await?;
    Ok(())
}
