use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EngineKind {
    Postgres,
    Clickhouse,
    Duckdb,
    Sqlite,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineInfo {
    pub engine: EngineKind,
    pub supports_transactions: bool,
    pub supports_ddl_rollback: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "lowercase")]
pub enum SqlValue {
    Null,
    Boolean(bool),
    Int64(i64),
    Float64(f64),
    Text(String),
    Json(String),
    Bytes(Vec<u8>),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Param {
    pub name: String,
    pub value: SqlValue,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Statement {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<Param>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResultSet {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<SqlValue>>,
    pub rows_affected: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRecord {
    pub id: i64,
    pub version: i32,
    pub kind: String,
    pub owner: String,
    pub data_json: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", content = "message", rename_all = "kebab-case")]
pub enum DbError {
    Unauthorized,
    UnknownView(String),
    InvalidQuery(String),
    ConstraintViolation(String),
    ResultTooLarge(String),
    Unsupported(String),
    Timeout,
    Unavailable(String),
}

impl DbError {
    pub fn status_code(&self) -> axum::http::StatusCode {
        use axum::http::StatusCode;
        match self {
            Self::Unauthorized => StatusCode::UNAUTHORIZED,
            Self::UnknownView(_) => StatusCode::NOT_FOUND,
            Self::InvalidQuery(_) => StatusCode::BAD_REQUEST,
            Self::ConstraintViolation(_) => StatusCode::CONFLICT,
            Self::ResultTooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            Self::Unsupported(_) => StatusCode::NOT_IMPLEMENTED,
            Self::Timeout => StatusCode::GATEWAY_TIMEOUT,
            Self::Unavailable(_) => StatusCode::BAD_GATEWAY,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ViewInfo {
    pub name: String,
    pub sql_query: String,
    pub description: String,
    pub proposed_by: String,
    pub allowed_roles: Vec<String>,
    pub approved: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MigrationSpec {
    pub version: u32,
    pub name: String,
    pub sql: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MigrationResult {
    pub schema: String,
    pub applied_versions: Vec<u32>,
    pub staged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableStats {
    pub name: String,
    pub engine: String,
    pub row_count: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchemaInspection {
    pub schema: String,
    pub engine: EngineKind,
    pub archived: bool,
    pub applied_versions: Vec<u32>,
    pub tables: Vec<TableStats>,
    pub dependent_views: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotInfo {
    pub schema: String,
    pub path: String,
    pub row_count: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupOptions {
    #[serde(default)]
    pub dry_run: bool,
    pub stage_ttl_secs: Option<u64>,
    pub audit_retention_days: Option<u32>,
    #[serde(default)]
    pub archive_unreferenced: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupReport {
    pub dropped_stages: Vec<String>,
    pub pruned_audit_rows: u64,
    pub archived_schemas: Vec<String>,
    pub analyzed_schemas: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEntry {
    pub id: i64,
    pub actor: String,
    pub action: String,
    pub target: String,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct HostContext {
    pub app_slug: String,
    pub caller: Option<String>,
    #[serde(default)]
    pub roles: Vec<String>,
    pub engine: Option<EngineKind>,
}
