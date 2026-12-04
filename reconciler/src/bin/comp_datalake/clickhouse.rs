use std::path::Path;

use reqwest::Client;
use serde_json::Value;

use crate::sql_params::{
    bind_named_params, effective_max_rows, schema_for_app, sha256_hex, validate_migration_sql,
    validate_readonly_query, validate_single_app_statement, Dialect,
};
use crate::types::{
    CleanupReport, DbError, EngineInfo, EngineKind, JsonRecord, MigrationResult, MigrationSpec,
    Param, ResultSet, SchemaInspection, SnapshotInfo, SqlValue, TableStats,
};

#[derive(Clone)]
pub struct ClickHouseBackend {
    pub base_url: String,
    pub admin_user: String,
    pub admin_password: String,
    pub http: Client,
}

impl ClickHouseBackend {
    pub fn from_env() -> Option<Self> {
        let base_url = std::env::var("CLICKHOUSE_URL").ok().filter(|s| !s.trim().is_empty())?;
        let admin_user = std::env::var("CLICKHOUSE_USER").unwrap_or_else(|_| "default".to_string());
        let admin_password = std::env::var("CLICKHOUSE_PASSWORD").unwrap_or_default();
        let http = Client::builder().timeout(std::time::Duration::from_secs(15)).build().ok()?;
        Some(Self {
            base_url: base_url.trim_end_matches('/').to_string(),
            admin_user,
            admin_password,
            http,
        })
    }

    pub fn engine_info(&self) -> EngineInfo {
        EngineInfo {
            engine: EngineKind::Clickhouse,
            supports_transactions: false,
            supports_ddl_rollback: false,
        }
    }

    async fn exec_raw(
        &self,
        database: Option<&str>,
        sql: &str,
        params: &[(String, String)],
        user: Option<(&str, &str)>,
    ) -> Result<String, DbError> {
        let mut query_pairs: Vec<(String, String)> = Vec::new();
        if let Some(db) = database {
            query_pairs.push(("database".to_string(), db.to_string()));
        }
        for (k, v) in params {
            query_pairs.push((format!("param_{k}"), v.clone()));
        }
        let url = if query_pairs.is_empty() {
            format!("{}/", self.base_url)
        } else {
            reqwest::Url::parse_with_params(&format!("{}/", self.base_url), &query_pairs)
                .map_err(|e| DbError::Unavailable(format!("invalid clickhouse url: {e}")))?
                .to_string()
        };

        let (u, p) = user.unwrap_or((self.admin_user.as_str(), self.admin_password.as_str()));
        let mut req = self.http.post(&url).basic_auth(u, Some(p)).body(sql.to_string());
        if u != self.admin_user {
            req = req.header("x-holon-role", u);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| DbError::Unavailable(format!("clickhouse request failed: {e}")))?;
        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| DbError::Unavailable(format!("clickhouse body read failed: {e}")))?;
        if !status.is_success() {
            if status.as_u16() == 403 {
                return Err(DbError::Unauthorized);
            }
            return Err(DbError::InvalidQuery(body.trim().to_string()));
        }
        Ok(body)
    }

    pub async fn ensure_app(&self, slug: &str) -> Result<String, DbError> {
        let db = schema_for_app(slug)?;
        let rw_user = format!("{db}_rw");
        let ddl = [
            format!("CREATE DATABASE IF NOT EXISTS {db}"),
            format!(
                "CREATE TABLE IF NOT EXISTS {db}.schema_migrations ( \
                    version UInt32, name String, sha256 String, applied_at DateTime64(3) DEFAULT now64(3) \
                 ) ENGINE = ReplacingMergeTree() ORDER BY version"
            ),
            format!(
                "CREATE TABLE IF NOT EXISTS {db}.records ( \
                    id Int64, version Int32 DEFAULT 1, kind String, owner String, data String, \
                    created_at DateTime64(3) DEFAULT now64(3) \
                 ) ENGINE = MergeTree() ORDER BY (created_at, id)"
            ),
            format!(
                "CREATE USER IF NOT EXISTS {rw_user} IDENTIFIED WITH no_password DEFAULT DATABASE {db}"
            ),
            format!("GRANT SELECT, INSERT ON {db}.* TO {rw_user}"),
        ];
        for stmt in ddl {
            self.exec_raw(None, &stmt, &[], None).await?;
        }
        Ok(db)
    }

    pub async fn query(
        &self,
        slug: &str,
        sql: &str,
        params: &[Param],
        max_rows: Option<u32>,
    ) -> Result<ResultSet, DbError> {
        let db = self.ensure_app(slug).await?;
        validate_readonly_query(sql)?;
        let cap = effective_max_rows(max_rows)?;
        let bound = bind_named_params(sql, params, Dialect::ClickHouse)?;
        let wrapped = format!("SELECT * FROM ({}) LIMIT {} FORMAT JSONCompact", bound.sql, cap + 1);
        let raw = self.exec_raw(Some(&db), &wrapped, &bound.ch_params, None).await?;
        parse_json_compact(&raw, cap)
    }

    pub async fn execute(
        &self,
        slug: &str,
        sql: &str,
        params: &[Param],
    ) -> Result<ResultSet, DbError> {
        let db = self.ensure_app(slug).await?;
        validate_single_app_statement(sql)?;
        let bound = bind_named_params(sql, params, Dialect::ClickHouse)?;
        let body = self.exec_raw(Some(&db), &bound.sql, &bound.ch_params, None).await?;
        if body.trim_start().starts_with('{') {
            return parse_json_compact(&body, crate::sql_params::HARD_MAX_ROWS);
        }
        Ok(ResultSet { columns: vec![], rows: vec![], rows_affected: 1, truncated: false })
    }

    pub async fn explain(
        &self,
        slug: &str,
        sql: &str,
        params: &[Param],
    ) -> Result<String, DbError> {
        let db = self.ensure_app(slug).await?;
        validate_readonly_query(sql)?;
        let bound = bind_named_params(sql, params, Dialect::ClickHouse)?;
        let explain_sql = if bound.sql.trim_start().to_uppercase().starts_with("EXPLAIN ") {
            bound.sql
        } else {
            format!("EXPLAIN {}", bound.sql)
        };
        self.exec_raw(Some(&db), &explain_sql, &bound.ch_params, None).await
    }

    pub async fn put_record(
        &self,
        slug: &str,
        caller: &str,
        kind: &str,
        data_json: &str,
    ) -> Result<JsonRecord, DbError> {
        let db = self.ensure_app(slug).await?;
        let next_id_raw = self
            .exec_raw(
                Some(&db),
                "SELECT coalesce(max(id), 0) + 1 AS next_id FROM records FORMAT JSONCompact",
                &[],
                None,
            )
            .await?;
        let next_id = parse_json_compact(&next_id_raw, 1)?
            .rows
            .first()
            .and_then(|r| r.first())
            .and_then(|v| match v {
                SqlValue::Int64(n) => Some(*n),
                _ => None,
            })
            .unwrap_or(1);
        let params = vec![
            Param { name: "id".into(), value: SqlValue::Int64(next_id) },
            Param { name: "kind".into(), value: SqlValue::Text(kind.to_string()) },
            Param { name: "owner".into(), value: SqlValue::Text(caller.to_string()) },
            Param { name: "data".into(), value: SqlValue::Text(data_json.to_string()) },
        ];
        self.execute(
            slug,
            "INSERT INTO records (id, version, kind, owner, data) VALUES (:id, 1, :kind, :owner, :data)",
            &params,
        )
        .await?;
        Ok(JsonRecord {
            id: next_id,
            version: 1,
            kind: kind.to_string(),
            owner: caller.to_string(),
            data_json: data_json.to_string(),
            created_at: jiff::Timestamp::now().to_string(),
        })
    }

    pub async fn list_records(
        &self,
        slug: &str,
        kind: Option<&str>,
        limit: Option<u32>,
        before_id: Option<i64>,
    ) -> Result<Vec<JsonRecord>, DbError> {
        let db = self.ensure_app(slug).await?;
        let cap = effective_max_rows(limit)?;
        let mut clauses = Vec::new();
        let mut params = Vec::new();
        if let Some(k) = kind {
            clauses.push("kind = :kind");
            params.push(Param { name: "kind".into(), value: SqlValue::Text(k.to_string()) });
        }
        if let Some(bid) = before_id {
            clauses.push("id < :before_id");
            params.push(Param { name: "before_id".into(), value: SqlValue::Int64(bid) });
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql = format!(
            "SELECT id, version, kind, owner, data, toString(created_at) AS created_at \
             FROM records {where_sql} ORDER BY id DESC LIMIT {cap} FORMAT JSONCompact"
        );
        let bound = bind_named_params(&sql, &params, Dialect::ClickHouse)?;
        let raw = self.exec_raw(Some(&db), &bound.sql, &bound.ch_params, None).await?;
        let rs = parse_json_compact(&raw, cap)?;
        Ok(rs
            .rows
            .into_iter()
            .filter_map(|row| {
                if row.len() < 6 {
                    return None;
                }
                Some(JsonRecord {
                    id: as_i64(&row[0]),
                    version: as_i64(&row[1]) as i32,
                    kind: as_str(&row[2]),
                    owner: as_str(&row[3]),
                    data_json: as_str(&row[4]),
                    created_at: as_str(&row[5]),
                })
            })
            .collect())
    }

    pub async fn migrate_app(
        &self,
        slug: &str,
        migrations: &[MigrationSpec],
        dry_run: bool,
        allow_destructive: bool,
    ) -> Result<MigrationResult, DbError> {
        let db = self.ensure_app(slug).await?;
        let mut sorted = migrations.to_vec();
        sorted.sort_by_key(|m| m.version);

        for m in &sorted {
            let actual = sha256_hex(&m.sql);
            if !m.sha256.is_empty() && m.sha256 != actual {
                return Err(DbError::ConstraintViolation(format!(
                    "checksum mismatch for migration {} ({}): expected {}, got {}",
                    m.version, m.name, m.sha256, actual
                )));
            }
            validate_migration_sql(&m.sql, allow_destructive)?;
        }

        let existing = self
            .exec_raw(
                Some(&db),
                "SELECT version, sha256 FROM schema_migrations FINAL ORDER BY version FORMAT JSONCompact",
                &[],
                None,
            )
            .await?;
        let rs = parse_json_compact(&existing, 10_000)?;
        let mut applied_map = std::collections::HashMap::new();
        for row in rs.rows {
            if row.len() >= 2 {
                applied_map.insert(as_i64(&row[0]) as u32, as_str(&row[1]));
            }
        }

        let mut pending = Vec::new();
        for m in &sorted {
            let hash = sha256_hex(&m.sql);
            if let Some(prev) = applied_map.get(&m.version) {
                if prev != &hash {
                    return Err(DbError::ConstraintViolation(format!(
                        "applied ClickHouse migration {} ({}) was mutated after deploy",
                        m.version, m.name
                    )));
                }
            } else {
                pending.push((m, hash));
            }
        }

        if dry_run {
            let stage_db = format!("{db}__stage");
            self.exec_raw(None, &format!("DROP DATABASE IF EXISTS {stage_db} SYNC"), &[], None)
                .await?;
            self.exec_raw(None, &format!("CREATE DATABASE {stage_db}"), &[], None).await?;
            let tbls = self
                .exec_raw(
                    None,
                    &format!(
                        "SELECT name FROM system.tables WHERE database = '{db}' FORMAT JSONCompact"
                    ),
                    &[],
                    None,
                )
                .await?;
            let tbl_rs = parse_json_compact(&tbls, 500)?;
            for row in tbl_rs.rows {
                if let Some(t) = row.first().map(as_str) {
                    let _ = self
                        .exec_raw(
                            None,
                            &format!("CREATE TABLE {stage_db}.{t} AS {db}.{t}"),
                            &[],
                            None,
                        )
                        .await;
                    let _ = self
                        .exec_raw(
                            None,
                            &format!(
                                "INSERT INTO {stage_db}.{t} SELECT * FROM {db}.{t} LIMIT 5000"
                            ),
                            &[],
                            None,
                        )
                        .await;
                }
            }
            for (m, _) in &pending {
                for stmt in split_ddl(&m.sql) {
                    self.exec_raw(Some(&stage_db), &stmt, &[], None).await?;
                }
            }
            self.exec_raw(None, &format!("DROP DATABASE IF EXISTS {stage_db} SYNC"), &[], None)
                .await?;
            return Ok(MigrationResult {
                schema: db,
                applied_versions: pending.iter().map(|(m, _)| m.version).collect(),
                staged: true,
            });
        }

        let mut newly_applied = Vec::new();
        for (m, hash) in pending {
            for stmt in split_ddl(&m.sql) {
                self.exec_raw(Some(&db), &stmt, &[], None).await?;
            }
            let params = vec![
                Param { name: "ver".into(), value: SqlValue::Int64(m.version as i64) },
                Param { name: "name".into(), value: SqlValue::Text(m.name.clone()) },
                Param { name: "hash".into(), value: SqlValue::Text(hash) },
            ];
            let bound = bind_named_params(
                "INSERT INTO schema_migrations (version, name, sha256) VALUES (:ver, :name, :hash)",
                &params,
                Dialect::ClickHouse,
            )?;
            self.exec_raw(Some(&db), &bound.sql, &bound.ch_params, None).await?;
            newly_applied.push(m.version);
        }

        Ok(MigrationResult { schema: db, applied_versions: newly_applied, staged: false })
    }

    pub async fn inspect_schema(&self, slug: &str) -> Result<SchemaInspection, DbError> {
        let db = self.ensure_app(slug).await?;
        let raw_tbls = self
            .exec_raw(
                None,
                &format!(
                    "SELECT name, engine, coalesce(total_rows, 0), coalesce(total_bytes, 0) \
                     FROM system.tables WHERE database = '{db}' ORDER BY name FORMAT JSONCompact"
                ),
                &[],
                None,
            )
            .await?;
        let rs = parse_json_compact(&raw_tbls, 500)?;
        let tables = rs
            .rows
            .into_iter()
            .filter(|r| r.len() >= 4)
            .map(|r| TableStats {
                name: as_str(&r[0]),
                engine: as_str(&r[1]),
                row_count: as_i64(&r[2]).max(0) as u64,
                bytes: as_i64(&r[3]).max(0) as u64,
            })
            .collect();

        let raw_mig = self
            .exec_raw(
                Some(&db),
                "SELECT version FROM schema_migrations FINAL ORDER BY version FORMAT JSONCompact",
                &[],
                None,
            )
            .await?;
        let mig_rs = parse_json_compact(&raw_mig, 1000)?;
        let applied_versions =
            mig_rs.rows.into_iter().filter_map(|r| r.first().map(|v| as_i64(v) as u32)).collect();

        Ok(SchemaInspection {
            schema: db,
            engine: EngineKind::Clickhouse,
            archived: false,
            applied_versions,
            tables,
            dependent_views: vec![],
        })
    }

    pub async fn snapshot_database(&self, slug: &str, dir: &Path) -> Result<SnapshotInfo, DbError> {
        let db = schema_for_app(slug)?;
        std::fs::create_dir_all(dir)
            .map_err(|e| DbError::Unavailable(format!("snapshot mkdir failed: {e}")))?;
        let raw = self
            .exec_raw(Some(&db), "SELECT * FROM records FORMAT JSONEachRow", &[], None)
            .await
            .unwrap_or_default();
        let ts = jiff::Timestamp::now().as_second();
        let path = dir.join(format!("{db}-clickhouse-{ts}.jsonl"));
        std::fs::write(&path, raw.as_bytes())
            .map_err(|e| DbError::Unavailable(format!("snapshot write failed: {e}")))?;
        Ok(SnapshotInfo {
            schema: db,
            path: path.display().to_string(),
            row_count: raw.lines().count() as u64,
            bytes: raw.len() as u64,
        })
    }

    pub async fn drop_database(&self, db_name: &str) -> Result<(), DbError> {
        self.exec_raw(None, &format!("DROP DATABASE IF EXISTS {db_name} SYNC"), &[], None).await?;
        Ok(())
    }

    pub async fn cleanup_stages(&self, dry_run: bool) -> Result<CleanupReport, DbError> {
        let raw = self
            .exec_raw(
                None,
                "SELECT name FROM system.databases WHERE name LIKE 'app_%__stage' FORMAT JSONCompact",
                &[],
                None,
            )
            .await?;
        let rs = parse_json_compact(&raw, 500)?;
        let mut dropped_stages = Vec::new();
        for row in rs.rows {
            if let Some(db) = row.first().map(as_str) {
                if !dry_run {
                    self.drop_database(&db).await?;
                }
                dropped_stages.push(db);
            }
        }
        Ok(CleanupReport {
            dropped_stages,
            pruned_audit_rows: 0,
            archived_schemas: vec![],
            analyzed_schemas: vec![],
        })
    }
}

fn split_ddl(sql: &str) -> Vec<String> {
    sql.split(';').map(str::trim).filter(|s| !s.is_empty()).map(ToString::to_string).collect()
}

fn parse_json_compact(raw: &str, max_rows: u32) -> Result<ResultSet, DbError> {
    let doc: Value = serde_json::from_str(raw)
        .map_err(|e| DbError::Unavailable(format!("invalid ClickHouse JSONCompact: {e}")))?;
    let columns = doc
        .get("meta")
        .and_then(|m| m.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|c| c.get("name").and_then(|n| n.as_str()).map(ToString::to_string))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let types = doc
        .get("meta")
        .and_then(|m| m.as_array())
        .map(|arr| {
            arr.iter()
                .map(|c| c.get("type").and_then(|t| t.as_str()).unwrap_or("String").to_string())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let raw_rows = doc.get("data").and_then(|d| d.as_array()).cloned().unwrap_or_default();
    let truncated = raw_rows.len() > max_rows as usize;
    let rows = raw_rows
        .into_iter()
        .take(max_rows as usize)
        .map(|row| {
            let cells = row.as_array().cloned().unwrap_or_default();
            cells
                .into_iter()
                .enumerate()
                .map(|(i, val)| {
                    let ty = types.get(i).map(String::as_str).unwrap_or("String");
                    json_to_sql_value(val, ty)
                })
                .collect()
        })
        .collect();

    Ok(ResultSet { columns, rows, rows_affected: 0, truncated })
}

fn json_to_sql_value(val: Value, ch_type: &str) -> SqlValue {
    match val {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Boolean(b),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SqlValue::Int64(i)
            } else if let Some(u) = n.as_u64() {
                if u <= i64::MAX as u64 {
                    SqlValue::Int64(u as i64)
                } else {
                    SqlValue::Text(u.to_string())
                }
            } else {
                SqlValue::Float64(n.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(s) => {
            // ClickHouse JSONCompact encodes Int64/UInt64 as JSON strings to prevent JS float precision loss
            if matches!(ch_type, "Int64" | "Int32" | "Int16" | "Int8" | "UInt32" | "UInt64") {
                if let Ok(parsed) = s.parse::<i64>() {
                    return SqlValue::Int64(parsed);
                }
            }
            if ch_type.starts_with("JSON") {
                SqlValue::Json(s)
            } else {
                SqlValue::Text(s)
            }
        }
        other => SqlValue::Json(other.to_string()),
    }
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
        SqlValue::Float64(f) => f.to_string(),
        SqlValue::Boolean(b) => b.to_string(),
        SqlValue::Null => String::new(),
        SqlValue::Bytes(b) => String::from_utf8_lossy(b).to_string(),
    }
}
