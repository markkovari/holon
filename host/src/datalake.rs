//! Host bridge for `holon:datalake/app-db`, `holon:datalake/admin`, and `analytics:query/reader`.
//!
//! `holon-host` injects the instance's bound `app_slug` and request-verified caller identity,
//! proxying WIT calls over internal HTTP RPC to `comp-datalake`. Guest components hold zero
//! network or egress authority.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::bindings::analytics::query::reader as query_reader;
use crate::bindings::holon::datalake::{admin, app_db, types};
use crate::Host;

#[derive(Clone, Debug, Default)]
pub struct DatalakeConfig {
    pub url: Option<String>,
    pub app_slug: Option<String>,
    pub engine: String,
    pub admin: bool,
    pub dev_caller: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct CallerContext {
    pub caller: Option<String>,
    pub roles: Vec<String>,
}

impl CallerContext {
    pub fn from_headers(headers: &hyper::HeaderMap, dev_caller: Option<&str>) -> Self {
        let caller = headers
            .get("tailscale-user-login")
            .or_else(|| headers.get("x-user-subject"))
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| dev_caller.map(ToString::to_string));

        let roles = headers
            .get("x-user-roles")
            .or_else(|| headers.get("tailscale-tags"))
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(',').map(|r| r.trim().to_string()).filter(|r| !r.is_empty()).collect())
            .unwrap_or_default();

        Self { caller, roles }
    }
}

#[derive(Serialize)]
struct RpcHostContext<'a> {
    app_slug: &'a str,
    caller: Option<&'a str>,
    roles: &'a [String],
    engine: &'a str,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "lowercase")]
enum WireSqlValue {
    Null,
    Boolean(bool),
    Int64(i64),
    Float64(f64),
    Text(String),
    Json(String),
    Bytes(Vec<u8>),
}

impl From<&types::SqlValue> for WireSqlValue {
    fn from(v: &types::SqlValue) -> Self {
        match v {
            types::SqlValue::Null => Self::Null,
            types::SqlValue::Boolean(b) => Self::Boolean(*b),
            types::SqlValue::Int64(n) => Self::Int64(*n),
            types::SqlValue::Float64(f) => Self::Float64(*f),
            types::SqlValue::Text(s) => Self::Text(s.clone()),
            types::SqlValue::Json(s) => Self::Json(s.clone()),
            types::SqlValue::Bytes(b) => Self::Bytes(b.clone()),
        }
    }
}

impl From<WireSqlValue> for types::SqlValue {
    fn from(v: WireSqlValue) -> Self {
        match v {
            WireSqlValue::Null => Self::Null,
            WireSqlValue::Boolean(b) => Self::Boolean(b),
            WireSqlValue::Int64(n) => Self::Int64(n),
            WireSqlValue::Float64(f) => Self::Float64(f),
            WireSqlValue::Text(s) => Self::Text(s),
            WireSqlValue::Json(s) => Self::Json(s),
            WireSqlValue::Bytes(b) => Self::Bytes(b),
        }
    }
}

#[derive(Serialize)]
struct WireParam<'a> {
    name: &'a str,
    value: WireSqlValue,
}

#[derive(Serialize)]
struct WireStatement<'a> {
    sql: &'a str,
    params: Vec<WireParam<'a>>,
}

#[derive(Deserialize)]
struct WireResultSet {
    columns: Vec<String>,
    rows: Vec<Vec<WireSqlValue>>,
    rows_affected: u64,
    truncated: bool,
}

impl From<WireResultSet> for types::ResultSet {
    fn from(r: WireResultSet) -> Self {
        Self {
            columns: r.columns,
            rows: r.rows.into_iter().map(|row| row.into_iter().map(Into::into).collect()).collect(),
            rows_affected: r.rows_affected,
            truncated: r.truncated,
        }
    }
}

#[derive(Deserialize)]
struct WireJsonRecord {
    id: i64,
    version: i32,
    kind: String,
    owner: String,
    data_json: String,
    created_at: String,
}

impl From<WireJsonRecord> for types::JsonRecord {
    fn from(r: WireJsonRecord) -> Self {
        Self {
            id: r.id,
            version: r.version,
            kind: r.kind,
            owner: r.owner,
            data_json: r.data_json,
            created_at: r.created_at,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum WireEngineKind {
    Postgres,
    Clickhouse,
    Duckdb,
    Sqlite,
}

impl From<WireEngineKind> for types::EngineKind {
    fn from(e: WireEngineKind) -> Self {
        match e {
            WireEngineKind::Postgres => Self::Postgres,
            WireEngineKind::Clickhouse => Self::Clickhouse,
            WireEngineKind::Duckdb => Self::Duckdb,
            WireEngineKind::Sqlite => Self::Sqlite,
        }
    }
}

#[derive(Deserialize)]
struct WireEngineInfo {
    engine: WireEngineKind,
    supports_transactions: bool,
    supports_ddl_rollback: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", content = "message", rename_all = "kebab-case")]
enum WireDbError {
    Unauthorized,
    UnknownView(String),
    InvalidQuery(String),
    ConstraintViolation(String),
    ResultTooLarge(String),
    Unsupported(String),
    Timeout,
    Unavailable(String),
}

impl From<WireDbError> for types::DbError {
    fn from(e: WireDbError) -> Self {
        match e {
            WireDbError::Unauthorized => Self::Unauthorized,
            WireDbError::UnknownView(s) => Self::UnknownView(s),
            WireDbError::InvalidQuery(s) => Self::InvalidQuery(s),
            WireDbError::ConstraintViolation(s) => Self::ConstraintViolation(s),
            WireDbError::ResultTooLarge(s) => Self::ResultTooLarge(s),
            WireDbError::Unsupported(s) => Self::Unsupported(s),
            WireDbError::Timeout => Self::Timeout,
            WireDbError::Unavailable(s) => Self::Unavailable(s),
        }
    }
}

#[derive(Deserialize)]
struct WireErrorEnvelope {
    error: WireDbError,
}

#[derive(Deserialize)]
struct WireViewInfo {
    name: String,
    sql_query: String,
    description: String,
    proposed_by: String,
    allowed_roles: Vec<String>,
    approved: bool,
    created_at: String,
}

impl From<WireViewInfo> for admin::ViewInfo {
    fn from(v: WireViewInfo) -> Self {
        Self {
            name: v.name,
            sql_query: v.sql_query,
            description: v.description,
            proposed_by: v.proposed_by,
            allowed_roles: v.allowed_roles,
            approved: v.approved,
            created_at: v.created_at,
        }
    }
}

#[derive(Deserialize)]
struct WireMigrationResult {
    schema: String,
    applied_versions: Vec<u32>,
    staged: bool,
}

#[derive(Deserialize)]
struct WireTableStats {
    name: String,
    engine: String,
    row_count: u64,
    bytes: u64,
}

#[derive(Deserialize)]
struct WireSchemaInspection {
    schema: String,
    engine: WireEngineKind,
    archived: bool,
    applied_versions: Vec<u32>,
    tables: Vec<WireTableStats>,
    dependent_views: Vec<String>,
}

#[derive(Deserialize)]
struct WireSnapshotInfo {
    schema: String,
    path: String,
    row_count: u64,
    bytes: u64,
}

#[derive(Deserialize)]
struct WireCleanupReport {
    dropped_stages: Vec<String>,
    pruned_audit_rows: u64,
    archived_schemas: Vec<String>,
    analyzed_schemas: Vec<String>,
}

#[derive(Deserialize)]
struct WireAuditEntry {
    id: i64,
    actor: String,
    action: String,
    target: String,
    status: String,
    created_at: String,
}

fn wire_params(params: &[types::Param]) -> Vec<WireParam<'_>> {
    params
        .iter()
        .map(|p| WireParam { name: &p.name, value: WireSqlValue::from(&p.value) })
        .collect()
}

async fn send_datalake_rpc<T: serde::de::DeserializeOwned>(
    http: reqwest::Client,
    base_url: String,
    path: &'static str,
    body: Value,
) -> Result<T, types::DbError> {
    let url = format!("{}{path}", base_url.trim_end_matches('/'));
    let resp = http
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| types::DbError::Unavailable(format!("datalake rpc failed: {e}")))?;
    let status = resp.status();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| types::DbError::Unavailable(format!("datalake rpc read failed: {e}")))?;
    if !status.is_success() {
        if let Ok(env) = serde_json::from_slice::<WireErrorEnvelope>(&bytes) {
            return Err(env.error.into());
        }
        return Err(types::DbError::Unavailable(format!(
            "datalake rpc {path} returned {status}: {}",
            String::from_utf8_lossy(&bytes)
        )));
    }
    serde_json::from_slice(&bytes)
        .map_err(|e| types::DbError::Unavailable(format!("invalid datalake rpc json: {e}")))
}

impl Host {
    fn datalake_ctx(&self) -> Result<(String, Value), types::DbError> {
        let base_url = self
            .datalake
            .url
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| types::DbError::Unavailable("comp-datalake URL not configured".into()))?
            .to_string();
        let app_slug = self
            .datalake
            .app_slug
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or(types::DbError::Unauthorized)?;
        let caller = self.caller.caller.as_deref().or(self.datalake.dev_caller.as_deref());
        let ctx = RpcHostContext {
            app_slug,
            caller,
            roles: &self.caller.roles,
            engine: if self.datalake.engine.is_empty() {
                "postgres"
            } else {
                &self.datalake.engine
            },
        };
        Ok((base_url, json!(ctx)))
    }

    fn call_datalake<T: serde::de::DeserializeOwned + Send + 'static>(
        &self,
        path: &'static str,
        body: Value,
    ) -> impl std::future::Future<Output = Result<T, types::DbError>> + Send {
        let http = self.fetch_http.clone();
        let base_url = self.datalake.url.clone().unwrap_or_default();
        async move {
            if base_url.trim().is_empty() {
                return Err(types::DbError::Unavailable("comp-datalake URL not configured".into()));
            }
            send_datalake_rpc(http, base_url, path, body).await
        }
    }
}

impl app_db::Host for Host {
    async fn get_engine_info(
        &mut self,
    ) -> wasmtime::Result<Result<types::EngineInfo, types::DbError>> {
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let fut = self
            .call_datalake::<WireEngineInfo>("/v1/rpc/app-db/engine-info", json!({ "ctx": ctx }));
        let res = fut.await;
        Ok(res.map(|i| types::EngineInfo {
            engine: i.engine.into(),
            supports_transactions: i.supports_transactions,
            supports_ddl_rollback: i.supports_ddl_rollback,
        }))
    }

    async fn query(
        &mut self,
        sql: String,
        params: Vec<types::Param>,
        max_rows: Option<u32>,
    ) -> wasmtime::Result<Result<types::ResultSet, types::DbError>> {
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let wp = wire_params(&params);
        let fut = self.call_datalake::<WireResultSet>(
            "/v1/rpc/app-db/query",
            json!({ "ctx": ctx, "sql": sql, "params": wp, "max_rows": max_rows }),
        );
        Ok(fut.await.map(Into::into))
    }

    async fn execute(
        &mut self,
        sql: String,
        params: Vec<types::Param>,
    ) -> wasmtime::Result<Result<types::ResultSet, types::DbError>> {
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let wp = wire_params(&params);
        let fut = self.call_datalake::<WireResultSet>(
            "/v1/rpc/app-db/execute",
            json!({ "ctx": ctx, "sql": sql, "params": wp }),
        );
        Ok(fut.await.map(Into::into))
    }

    async fn execute_batch(
        &mut self,
        stmts: Vec<types::Statement>,
    ) -> wasmtime::Result<Result<Vec<types::ResultSet>, types::DbError>> {
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let ws: Vec<WireStatement<'_>> = stmts
            .iter()
            .map(|s| WireStatement { sql: &s.sql, params: wire_params(&s.params) })
            .collect();
        let fut = self.call_datalake::<Vec<WireResultSet>>(
            "/v1/rpc/app-db/execute-batch",
            json!({ "ctx": ctx, "stmts": ws }),
        );
        Ok(fut.await.map(|v| v.into_iter().map(Into::into).collect()))
    }

    async fn explain(
        &mut self,
        sql: String,
        params: Vec<types::Param>,
    ) -> wasmtime::Result<Result<String, types::DbError>> {
        #[derive(Deserialize)]
        struct PlanResp {
            plan: String,
        }
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let wp = wire_params(&params);
        let fut = self.call_datalake::<PlanResp>(
            "/v1/rpc/app-db/explain",
            json!({ "ctx": ctx, "sql": sql, "params": wp }),
        );
        Ok(fut.await.map(|p| p.plan))
    }

    async fn put_record(
        &mut self,
        kind: String,
        data_json: String,
    ) -> wasmtime::Result<Result<types::JsonRecord, types::DbError>> {
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let fut = self.call_datalake::<WireJsonRecord>(
            "/v1/rpc/app-db/put-record",
            json!({ "ctx": ctx, "kind": kind, "data_json": data_json }),
        );
        Ok(fut.await.map(Into::into))
    }

    async fn list_records(
        &mut self,
        kind: Option<String>,
        limit: Option<u32>,
        before_id: Option<i64>,
    ) -> wasmtime::Result<Result<Vec<types::JsonRecord>, types::DbError>> {
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let fut = self.call_datalake::<Vec<WireJsonRecord>>(
            "/v1/rpc/app-db/list-records",
            json!({ "ctx": ctx, "kind": kind, "limit": limit, "before_id": before_id }),
        );
        Ok(fut.await.map(|v| v.into_iter().map(Into::into).collect()))
    }

    async fn delete_record(&mut self, id: i64) -> wasmtime::Result<Result<bool, types::DbError>> {
        #[derive(Deserialize)]
        struct DelResp {
            deleted: bool,
        }
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let fut = self.call_datalake::<DelResp>(
            "/v1/rpc/app-db/delete-record",
            json!({ "ctx": ctx, "id": id }),
        );
        Ok(fut.await.map(|d| d.deleted))
    }
}

impl query_reader::Host for Host {
    async fn query_view(
        &mut self,
        view_name: String,
        params: Vec<types::Param>,
        max_rows: Option<u32>,
    ) -> wasmtime::Result<Result<types::ResultSet, types::DbError>> {
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let wp = wire_params(&params);
        let fut = self.call_datalake::<WireResultSet>(
            "/v1/rpc/query-view",
            json!({ "ctx": ctx, "view_name": view_name, "params": wp, "max_rows": max_rows }),
        );
        Ok(fut.await.map(Into::into))
    }
}

impl admin::Host for Host {
    async fn metadata_json(&mut self) -> wasmtime::Result<Result<String, types::DbError>> {
        #[derive(Deserialize)]
        struct MetaResp {
            metadata_json: String,
        }
        if !self.datalake.admin {
            return Ok(Err(types::DbError::Unauthorized));
        }
        let fut = self.call_datalake::<MetaResp>("/v1/rpc/admin/metadata-json", json!({}));
        Ok(fut.await.map(|m| m.metadata_json))
    }

    async fn list_views(
        &mut self,
    ) -> wasmtime::Result<Result<Vec<admin::ViewInfo>, types::DbError>> {
        if !self.datalake.admin {
            return Ok(Err(types::DbError::Unauthorized));
        }
        let fut = self.call_datalake::<Vec<WireViewInfo>>("/v1/rpc/admin/list-views", json!({}));
        Ok(fut.await.map(|v| v.into_iter().map(Into::into).collect()))
    }

    async fn propose_view(
        &mut self,
        name: String,
        sql: String,
        description: String,
        allowed_roles: Vec<String>,
    ) -> wasmtime::Result<Result<admin::ViewInfo, types::DbError>> {
        if !self.datalake.admin {
            return Ok(Err(types::DbError::Unauthorized));
        }
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let fut = self.call_datalake::<WireViewInfo>(
            "/v1/rpc/admin/propose-view",
            json!({
                "ctx": ctx,
                "name": name,
                "sql": sql,
                "description": description,
                "allowed_roles": allowed_roles,
            }),
        );
        Ok(fut.await.map(Into::into))
    }

    async fn approve_view(
        &mut self,
        name: String,
    ) -> wasmtime::Result<Result<admin::ViewInfo, types::DbError>> {
        if !self.datalake.admin {
            return Ok(Err(types::DbError::Unauthorized));
        }
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let fut = self.call_datalake::<WireViewInfo>(
            "/v1/rpc/admin/approve-view",
            json!({ "ctx": ctx, "name": name }),
        );
        Ok(fut.await.map(Into::into))
    }

    async fn list_audit(
        &mut self,
        limit: Option<u32>,
    ) -> wasmtime::Result<Result<Vec<admin::AuditEntry>, types::DbError>> {
        if !self.datalake.admin {
            return Ok(Err(types::DbError::Unauthorized));
        }
        let fut = self.call_datalake::<Vec<WireAuditEntry>>(
            "/v1/rpc/admin/list-audit",
            json!({ "limit": limit }),
        );
        Ok(fut.await.map(|v| {
            v.into_iter()
                .map(|a| admin::AuditEntry {
                    id: a.id,
                    actor: a.actor,
                    action: a.action,
                    target: a.target,
                    status: a.status,
                    created_at: a.created_at,
                })
                .collect()
        }))
    }

    async fn migrate_app(
        &mut self,
        slug: String,
        migrations: Vec<admin::MigrationSpec>,
        dry_run: bool,
        allow_destructive: bool,
    ) -> wasmtime::Result<Result<admin::MigrationResult, types::DbError>> {
        if !self.datalake.admin {
            return Ok(Err(types::DbError::Unauthorized));
        }
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let wire_migs: Vec<Value> = migrations
            .into_iter()
            .map(|m| json!({ "version": m.version, "name": m.name, "sql": m.sql, "sha256": m.sha256 }))
            .collect();
        let fut = self.call_datalake::<WireMigrationResult>(
            "/v1/rpc/admin/migrate-app",
            json!({
                "ctx": ctx,
                "slug": slug,
                "migrations": wire_migs,
                "dry_run": dry_run,
                "allow_destructive": allow_destructive,
            }),
        );
        Ok(fut.await.map(|r| admin::MigrationResult {
            schema: r.schema,
            applied_versions: r.applied_versions,
            staged: r.staged,
        }))
    }

    async fn inspect_schema(
        &mut self,
        slug: String,
    ) -> wasmtime::Result<Result<admin::SchemaInspection, types::DbError>> {
        if !self.datalake.admin {
            return Ok(Err(types::DbError::Unauthorized));
        }
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let fut = self.call_datalake::<WireSchemaInspection>(
            "/v1/rpc/admin/inspect-schema",
            json!({ "ctx": ctx, "slug": slug }),
        );
        Ok(fut.await.map(|i| admin::SchemaInspection {
            schema: i.schema,
            engine: i.engine.into(),
            archived: i.archived,
            applied_versions: i.applied_versions,
            tables: i
                .tables
                .into_iter()
                .map(|t| admin::TableStats {
                    name: t.name,
                    engine: t.engine,
                    row_count: t.row_count,
                    bytes: t.bytes,
                })
                .collect(),
            dependent_views: i.dependent_views,
        }))
    }

    async fn archive_app(
        &mut self,
        slug: String,
    ) -> wasmtime::Result<Result<admin::SnapshotInfo, types::DbError>> {
        if !self.datalake.admin {
            return Ok(Err(types::DbError::Unauthorized));
        }
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let fut = self.call_datalake::<WireSnapshotInfo>(
            "/v1/rpc/admin/archive-app",
            json!({ "ctx": ctx, "slug": slug }),
        );
        Ok(fut.await.map(|s| admin::SnapshotInfo {
            schema: s.schema,
            path: s.path,
            row_count: s.row_count,
            bytes: s.bytes,
        }))
    }

    async fn purge_app(
        &mut self,
        slug: String,
        confirm_slug: String,
    ) -> wasmtime::Result<Result<admin::SnapshotInfo, types::DbError>> {
        if !self.datalake.admin {
            return Ok(Err(types::DbError::Unauthorized));
        }
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let fut = self.call_datalake::<WireSnapshotInfo>(
            "/v1/rpc/admin/purge-app",
            json!({ "ctx": ctx, "slug": slug, "confirm_slug": confirm_slug }),
        );
        Ok(fut.await.map(|s| admin::SnapshotInfo {
            schema: s.schema,
            path: s.path,
            row_count: s.row_count,
            bytes: s.bytes,
        }))
    }

    async fn cleanup(
        &mut self,
        opts: admin::CleanupOptions,
    ) -> wasmtime::Result<Result<admin::CleanupReport, types::DbError>> {
        if !self.datalake.admin {
            return Ok(Err(types::DbError::Unauthorized));
        }
        let (_, ctx) = match self.datalake_ctx() {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let fut = self.call_datalake::<WireCleanupReport>(
            "/v1/rpc/admin/cleanup",
            json!({
                "ctx": ctx,
                "opts": {
                    "dry_run": opts.dry_run,
                    "stage_ttl_secs": opts.stage_ttl_secs,
                    "audit_retention_days": opts.audit_retention_days,
                    "archive_unreferenced": opts.archive_unreferenced,
                }
            }),
        );
        Ok(fut.await.map(|r| admin::CleanupReport {
            dropped_stages: r.dropped_stages,
            pruned_audit_rows: r.pruned_audit_rows,
            archived_schemas: r.archived_schemas,
            analyzed_schemas: r.analyzed_schemas,
        }))
    }
}
