use std::path::Path;
use std::str::FromStr;

use deadpool_postgres::{Manager, ManagerConfig, Pool, RecyclingMethod};
use serde_json::Value;
use tokio_postgres::types::{IsNull, ToSql, Type};
use tokio_postgres::{NoTls, Row};

use crate::sql_params::{
    bind_named_params, effective_max_rows, schema_for_app, sha256_hex, validate_identifier,
    validate_migration_sql, validate_readonly_query, validate_single_app_statement, Dialect,
};
use crate::types::{
    AuditEntry, CleanupOptions, CleanupReport, DbError, EngineInfo, EngineKind, JsonRecord,
    MigrationResult, MigrationSpec, Param, ResultSet, SchemaInspection, SnapshotInfo, SqlValue,
    Statement, TableStats, ViewInfo,
};

const PLATFORM_SQL_V1: &str = include_str!("migrations/pg_0001_platform.sql");

#[derive(Clone)]
pub struct PostgresBackend {
    pub admin_pool: Pool,
    pub runtime_pool: Pool,
    pub uses_isolated_runtime_role: bool,
}

#[derive(Debug)]
struct PgParam(SqlValue);

impl ToSql for PgParam {
    fn to_sql(
        &self,
        ty: &Type,
        out: &mut tokio_postgres::types::private::BytesMut,
    ) -> Result<IsNull, Box<dyn std::error::Error + Sync + Send>> {
        match &self.0 {
            SqlValue::Null => Ok(IsNull::Yes),
            SqlValue::Boolean(b) => b.to_sql(ty, out),
            SqlValue::Int64(n) => {
                if *ty == Type::INT4 {
                    i32::try_from(*n)?.to_sql(ty, out)
                } else if *ty == Type::INT2 {
                    i16::try_from(*n)?.to_sql(ty, out)
                } else if *ty == Type::FLOAT8 {
                    (*n as f64).to_sql(ty, out)
                } else if *ty == Type::TEXT || *ty == Type::VARCHAR {
                    n.to_string().to_sql(ty, out)
                } else {
                    n.to_sql(ty, out)
                }
            }
            SqlValue::Float64(f) => {
                if *ty == Type::FLOAT4 {
                    (*f as f32).to_sql(ty, out)
                } else {
                    f.to_sql(ty, out)
                }
            }
            SqlValue::Text(s) => {
                if *ty == Type::JSONB {
                    out.extend_from_slice(&[1u8]);
                    out.extend_from_slice(s.as_bytes());
                    Ok(IsNull::No)
                } else {
                    s.to_sql(ty, out)
                }
            }
            SqlValue::Json(s) => {
                if *ty == Type::JSONB {
                    out.extend_from_slice(&[1u8]);
                    out.extend_from_slice(s.as_bytes());
                    Ok(IsNull::No)
                } else {
                    s.to_sql(ty, out)
                }
            }
            SqlValue::Bytes(b) => b.to_sql(ty, out),
        }
    }

    fn accepts(ty: &Type) -> bool {
        matches!(
            *ty,
            Type::BOOL
                | Type::INT2
                | Type::INT4
                | Type::INT8
                | Type::FLOAT4
                | Type::FLOAT8
                | Type::TEXT
                | Type::VARCHAR
                | Type::NAME
                | Type::JSON
                | Type::JSONB
                | Type::BYTEA
                | Type::UNKNOWN
        )
    }

    tokio_postgres::types::to_sql_checked!();
}

impl PostgresBackend {
    pub async fn connect(database_url: &str) -> Result<Self, String> {
        let admin_cfg = tokio_postgres::Config::from_str(database_url)
            .map_err(|e| format!("invalid DATABASE_URL: {e}"))?;
        let admin_mgr = Manager::from_config(
            admin_cfg.clone(),
            NoTls,
            ManagerConfig { recycling_method: RecyclingMethod::Fast },
        );
        let admin_pool = Pool::builder(admin_mgr)
            .max_size(12)
            .build()
            .map_err(|e| format!("admin pool build failed: {e}"))?;

        let client = admin_pool.get().await.map_err(|e| format!("postgres connect failed: {e}"))?;

        // Run versioned embedded platform migration
        client
            .batch_execute(PLATFORM_SQL_V1)
            .await
            .map_err(|e| format!("platform migration failed: {e}"))?;
        let sha = sha256_hex(PLATFORM_SQL_V1);
        let _ = client
            .execute(
                "INSERT INTO public.datalake_schema_migrations (version, name, sha256) \
                 VALUES (1, 'pg_0001_platform', $1) ON CONFLICT (version) DO NOTHING",
                &[&sha],
            )
            .await;

        // Ensure datalake_ro + holon_runtime roles exist cleanly
        let runtime_pass = std::env::var("HOLON_RUNTIME_DB_PASS")
            .unwrap_or_else(|_| "holon_runtime_internal".to_string());
        let role_setup_ok = client
            .batch_execute(&format!(
                "DO $$ BEGIN \
                    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'datalake_ro') THEN \
                        CREATE ROLE datalake_ro NOLOGIN; \
                    END IF; \
                    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'holon_runtime') THEN \
                        CREATE ROLE holon_runtime WITH LOGIN PASSWORD '{}' NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE; \
                    ELSE \
                        ALTER ROLE holon_runtime WITH LOGIN PASSWORD '{}' NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE; \
                    END IF; \
                    GRANT datalake_ro TO holon_runtime; \
                    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM holon_runtime; \
                 END $$;",
                runtime_pass.replace('\'', "''"),
                runtime_pass.replace('\'', "''"),
            ))
            .await
            .is_ok();

        let (runtime_pool, uses_isolated_runtime_role) = if role_setup_ok {
            let mut rt_cfg = admin_cfg;
            rt_cfg.user("holon_runtime");
            rt_cfg.password(&runtime_pass);
            let rt_mgr = Manager::from_config(
                rt_cfg,
                NoTls,
                ManagerConfig { recycling_method: RecyclingMethod::Fast },
            );
            match Pool::builder(rt_mgr).max_size(24).build() {
                Ok(p) if p.get().await.is_ok() => (p, true),
                _ => (admin_pool.clone(), false),
            }
        } else {
            (admin_pool.clone(), false)
        };

        Ok(Self { admin_pool, runtime_pool, uses_isolated_runtime_role })
    }

    pub fn engine_info(&self) -> EngineInfo {
        EngineInfo {
            engine: EngineKind::Postgres,
            supports_transactions: true,
            supports_ddl_rollback: true,
        }
    }

    pub async fn ensure_app(&self, slug: &str) -> Result<String, DbError> {
        let schema = schema_for_app(slug)?;
        let owner_role = format!("{schema}_owner");
        let rw_role = format!("{schema}_rw");
        let client = self
            .admin_pool
            .get()
            .await
            .map_err(|e| DbError::Unavailable(format!("pool get failed: {e}")))?;

        let ddl = format!(
            "DO $$ BEGIN \
                IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{owner_role}') THEN \
                    CREATE ROLE {owner_role} NOLOGIN; \
                END IF; \
                IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{rw_role}') THEN \
                    CREATE ROLE {rw_role} NOLOGIN; \
                END IF; \
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'holon_runtime') THEN \
                    GRANT {rw_role} TO holon_runtime; \
                END IF; \
             END $$; \
             CREATE SCHEMA IF NOT EXISTS {schema}; \
             ALTER SCHEMA {schema} OWNER TO {owner_role}; \
             GRANT USAGE ON SCHEMA {schema} TO {rw_role}; \
             GRANT USAGE ON SCHEMA {schema} TO datalake_ro; \
             CREATE TABLE IF NOT EXISTS {schema}.schema_migrations ( \
                 version INT PRIMARY KEY, \
                 name TEXT NOT NULL DEFAULT 'init', \
                 sha256 TEXT NOT NULL DEFAULT '', \
                 applied_at TIMESTAMPTZ NOT NULL DEFAULT now() \
             ); \
             ALTER TABLE {schema}.schema_migrations ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT 'init'; \
             ALTER TABLE {schema}.schema_migrations ADD COLUMN IF NOT EXISTS sha256 TEXT NOT NULL DEFAULT ''; \
             CREATE TABLE IF NOT EXISTS {schema}.records ( \
                 id SERIAL PRIMARY KEY, \
                 version INT NOT NULL DEFAULT 1, \
                 kind TEXT NOT NULL DEFAULT 'default', \
                 owner TEXT NOT NULL, \
                 data JSONB NOT NULL, \
                 created_at TIMESTAMPTZ NOT NULL DEFAULT now() \
             ); \
             GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA {schema} TO {rw_role}; \
             GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA {schema} TO {rw_role}; \
             GRANT SELECT ON ALL TABLES IN SCHEMA {schema} TO datalake_ro; \
             ALTER DEFAULT PRIVILEGES FOR ROLE {owner_role} IN SCHEMA {schema} \
                 GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {rw_role}; \
             ALTER DEFAULT PRIVILEGES FOR ROLE {owner_role} IN SCHEMA {schema} \
                 GRANT USAGE, SELECT ON SEQUENCES TO {rw_role}; \
             ALTER DEFAULT PRIVILEGES FOR ROLE {owner_role} IN SCHEMA {schema} \
                 GRANT SELECT ON TABLES TO datalake_ro;"
        );
        client.batch_execute(&ddl).await.map_err(map_pg_err)?;

        let _ = client
            .execute(
                "INSERT INTO public.datalake_app_registry (slug, engine, schema_name, archived, updated_at) \
                 VALUES ($1, 'postgres', $2, false, now()) \
                 ON CONFLICT (slug) DO UPDATE SET schema_name = EXCLUDED.schema_name, updated_at = now()",
                &[&slug, &schema],
            )
            .await;

        Ok(schema)
    }

    pub async fn write_audit(&self, actor: &str, action: &str, target: &str, status: &str) {
        if let Ok(client) = self.admin_pool.get().await {
            let _ = client
                .execute(
                    "INSERT INTO public.audit_log (actor, action, target, status) VALUES ($1, $2, $3, $4)",
                    &[&actor, &action, &target, &status],
                )
                .await;
        }
    }

    async fn setup_runtime_tx(
        tx: &tokio_postgres::Transaction<'_>,
        role: &str,
        search_path: &str,
        caller: &str,
        read_only: bool,
    ) -> Result<(), DbError> {
        let ro_clause = if read_only { "SET LOCAL TRANSACTION READ ONLY; " } else { "" };
        let preamble = format!(
            "{ro_clause}SET LOCAL ROLE {role}; SET LOCAL search_path = {search_path}; \
             SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '15s';"
        );
        tx.batch_execute(&preamble).await.map_err(map_pg_err)?;
        tx.execute("SELECT set_config('holon.caller', $1, true)", &[&caller])
            .await
            .map_err(map_pg_err)?;
        Ok(())
    }

    pub async fn query(
        &self,
        slug: &str,
        caller: &str,
        sql: &str,
        params: &[Param],
        max_rows: Option<u32>,
    ) -> Result<ResultSet, DbError> {
        let schema = self.ensure_app(slug).await?;
        validate_readonly_query(sql)?;
        let cap = effective_max_rows(max_rows)?;
        let bound = bind_named_params(sql, params, Dialect::Postgres)?;
        let wrapped = format!("SELECT * FROM ({}) AS _holon_q LIMIT {}", bound.sql, cap + 1);

        let mut client = self
            .runtime_pool
            .get()
            .await
            .map_err(|e| DbError::Unavailable(format!("runtime pool failed: {e}")))?;
        let tx = client.transaction().await.map_err(map_pg_err)?;
        Self::setup_runtime_tx(
            &tx,
            &format!("{schema}_rw"),
            &format!("{schema}, pg_catalog"),
            caller,
            true,
        )
        .await?;

        let stmt = tx.prepare(&wrapped).await.map_err(map_pg_err)?;
        let boxed: Vec<PgParam> = bound.pg_values.into_iter().map(PgParam).collect();
        let refs: Vec<&(dyn ToSql + Sync)> =
            boxed.iter().map(|p| p as &(dyn ToSql + Sync)).collect();
        let rows = tx.query(&stmt, &refs).await.map_err(map_pg_err)?;
        let rs = rows_to_result_set(&rows, 0, Some(cap))?;
        tx.commit().await.map_err(map_pg_err)?;
        Ok(rs)
    }

    pub async fn execute(
        &self,
        slug: &str,
        caller: &str,
        sql: &str,
        params: &[Param],
    ) -> Result<ResultSet, DbError> {
        let schema = self.ensure_app(slug).await?;
        validate_single_app_statement(sql)?;
        let bound = bind_named_params(sql, params, Dialect::Postgres)?;

        let mut client = self
            .runtime_pool
            .get()
            .await
            .map_err(|e| DbError::Unavailable(format!("runtime pool failed: {e}")))?;
        let tx = client.transaction().await.map_err(map_pg_err)?;
        Self::setup_runtime_tx(
            &tx,
            &format!("{schema}_rw"),
            &format!("{schema}, pg_catalog"),
            caller,
            false,
        )
        .await?;

        let rs = run_statement_in_tx(&tx, &bound.sql, bound.pg_values).await?;
        tx.commit().await.map_err(map_pg_err)?;
        Ok(rs)
    }

    pub async fn execute_batch(
        &self,
        slug: &str,
        caller: &str,
        stmts: &[Statement],
    ) -> Result<Vec<ResultSet>, DbError> {
        let schema = self.ensure_app(slug).await?;
        for s in stmts {
            validate_single_app_statement(&s.sql)?;
        }
        let mut client = self
            .runtime_pool
            .get()
            .await
            .map_err(|e| DbError::Unavailable(format!("runtime pool failed: {e}")))?;
        let tx = client.transaction().await.map_err(map_pg_err)?;
        Self::setup_runtime_tx(
            &tx,
            &format!("{schema}_rw"),
            &format!("{schema}, pg_catalog"),
            caller,
            false,
        )
        .await?;

        let mut out = Vec::with_capacity(stmts.len());
        for s in stmts {
            let bound = bind_named_params(&s.sql, &s.params, Dialect::Postgres)?;
            out.push(run_statement_in_tx(&tx, &bound.sql, bound.pg_values).await?);
        }
        tx.commit().await.map_err(map_pg_err)?;
        Ok(out)
    }

    pub async fn explain(
        &self,
        slug: &str,
        caller: &str,
        sql: &str,
        params: &[Param],
    ) -> Result<String, DbError> {
        let schema = self.ensure_app(slug).await?;
        validate_readonly_query(sql)?;
        let bound = bind_named_params(sql, params, Dialect::Postgres)?;
        let explain_sql = if bound.sql.trim_start().to_uppercase().starts_with("EXPLAIN ") {
            bound.sql
        } else {
            format!("EXPLAIN {}", bound.sql)
        };

        let mut client = self
            .runtime_pool
            .get()
            .await
            .map_err(|e| DbError::Unavailable(format!("runtime pool failed: {e}")))?;
        let tx = client.transaction().await.map_err(map_pg_err)?;
        Self::setup_runtime_tx(
            &tx,
            &format!("{schema}_rw"),
            &format!("{schema}, pg_catalog"),
            caller,
            true,
        )
        .await?;

        let stmt = tx.prepare(&explain_sql).await.map_err(map_pg_err)?;
        let boxed: Vec<PgParam> = bound.pg_values.into_iter().map(PgParam).collect();
        let refs: Vec<&(dyn ToSql + Sync)> =
            boxed.iter().map(|p| p as &(dyn ToSql + Sync)).collect();
        let rows = tx.query(&stmt, &refs).await.map_err(map_pg_err)?;
        let mut lines = Vec::with_capacity(rows.len());
        for r in rows {
            if let Ok(line) = r.try_get::<_, String>(0) {
                lines.push(line);
            }
        }
        tx.rollback().await.map_err(map_pg_err)?;
        Ok(lines.join("\n"))
    }

    pub async fn put_record(
        &self,
        slug: &str,
        caller: &str,
        kind: &str,
        data_json: &str,
    ) -> Result<JsonRecord, DbError> {
        let _: Value = serde_json::from_str(data_json)
            .map_err(|e| DbError::InvalidQuery(format!("invalid JSON body: {e}")))?;
        let rs = self
            .execute(
                slug,
                caller,
                "INSERT INTO records (version, kind, owner, data) \
                 VALUES (1, :kind, :owner, :data::jsonb) \
                 RETURNING id, version, kind, owner, data::text, created_at",
                &[
                    Param { name: "kind".into(), value: SqlValue::Text(kind.to_string()) },
                    Param { name: "owner".into(), value: SqlValue::Text(caller.to_string()) },
                    Param { name: "data".into(), value: SqlValue::Text(data_json.to_string()) },
                ],
            )
            .await?;
        row_to_json_record(rs.rows.first().ok_or_else(|| {
            DbError::Unavailable("INSERT INTO records returned no row".to_string())
        })?)
    }

    pub async fn list_records(
        &self,
        slug: &str,
        caller: &str,
        kind: Option<&str>,
        limit: Option<u32>,
        before_id: Option<i64>,
    ) -> Result<Vec<JsonRecord>, DbError> {
        let cap = effective_max_rows(limit)?;
        let mut params = Vec::new();
        let mut clauses = Vec::new();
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
            "SELECT id, version, kind, owner, data::text, created_at \
             FROM records {where_sql} ORDER BY id DESC"
        );
        let rs = self.query(slug, caller, &sql, &params, Some(cap)).await?;
        rs.rows.iter().map(|r| row_to_json_record(r)).collect()
    }

    pub async fn delete_record(&self, slug: &str, caller: &str, id: i64) -> Result<bool, DbError> {
        let rs = self
            .execute(
                slug,
                caller,
                "DELETE FROM records WHERE id = :id",
                &[Param { name: "id".into(), value: SqlValue::Int64(id) }],
            )
            .await?;
        Ok(rs.rows_affected > 0)
    }

    pub async fn query_view(
        &self,
        subject: &str,
        roles: &[String],
        view_name: &str,
        params: &[Param],
        max_rows: Option<u32>,
    ) -> Result<ResultSet, DbError> {
        let client = self
            .admin_pool
            .get()
            .await
            .map_err(|e| DbError::Unavailable(format!("pool get failed: {e}")))?;

        let (view_sql, allowed_roles): (String, Vec<String>) = match view_name {
            "upcoming_vacations" => (
                "SELECT user_login, display_name, start_date, end_date FROM vacations WHERE end_date >= CURRENT_DATE ORDER BY start_date".to_string(),
                vec!["admin".into(), "tag:eng".into(), "agent:digest".into(), "member".into()],
            ),
            "open_tasks" => (
                "SELECT id, title, status, assignee FROM tasks WHERE status != 'done' AND (assignee = current_setting('holon.caller', true) OR visibility = 'team')".to_string(),
                vec!["admin".into(), "tag:eng".into(), "agent:digest".into(), "member".into()],
            ),
            "active_claude_sessions" => (
                "SELECT session_id, user_login, repo, started_at FROM claude_sessions WHERE active = true AND user_login = current_setting('holon.caller', true)".to_string(),
                vec!["admin".into(), "tag:eng".into()],
            ),
            _ => {
                let row = client
                    .query_opt(
                        "SELECT sql_query, allowed_roles FROM public.datalake_views WHERE name = $1 AND approved = true",
                        &[&view_name],
                    )
                    .await
                    .map_err(map_pg_err)?;
                let Some(row) = row else {
                    self.write_audit(subject, "query_view", view_name, "not_found").await;
                    return Err(DbError::UnknownView(view_name.to_string()));
                };
                (row.get(0), row.get(1))
            }
        };

        if !roles.iter().any(|r| allowed_roles.iter().any(|a| a == r || a == "*")) {
            self.write_audit(subject, "query_view", view_name, "denied").await;
            return Err(DbError::Unauthorized);
        }

        let cap = effective_max_rows(max_rows)?;
        let bound = bind_named_params(&view_sql, params, Dialect::Postgres)?;
        let wrapped = format!("SELECT * FROM ({}) AS _holon_v LIMIT {}", bound.sql, cap + 1);

        let mut rt_client = self
            .runtime_pool
            .get()
            .await
            .map_err(|e| DbError::Unavailable(format!("runtime pool failed: {e}")))?;
        let tx = rt_client.transaction().await.map_err(map_pg_err)?;
        Self::setup_runtime_tx(&tx, "datalake_ro", "public, pg_catalog", subject, true).await?;

        let stmt = tx.prepare(&wrapped).await.map_err(map_pg_err)?;
        let boxed: Vec<PgParam> = bound.pg_values.into_iter().map(PgParam).collect();
        let refs: Vec<&(dyn ToSql + Sync)> =
            boxed.iter().map(|p| p as &(dyn ToSql + Sync)).collect();
        let rows = tx.query(&stmt, &refs).await.map_err(map_pg_err)?;
        let rs = rows_to_result_set(&rows, 0, Some(cap))?;
        tx.commit().await.map_err(map_pg_err)?;
        self.write_audit(subject, "query_view", view_name, "ok").await;
        Ok(rs)
    }

    pub async fn list_views(&self) -> Result<Vec<ViewInfo>, DbError> {
        let client =
            self.admin_pool.get().await.map_err(|e| DbError::Unavailable(e.to_string()))?;
        let rows = client
            .query(
                "SELECT name, sql_query, description, proposed_by, allowed_roles, approved, created_at::text \
                 FROM public.datalake_views ORDER BY created_at DESC",
                &[],
            )
            .await
            .map_err(map_pg_err)?;
        Ok(rows
            .into_iter()
            .map(|r| ViewInfo {
                name: r.get(0),
                sql_query: r.get(1),
                description: r.get(2),
                proposed_by: r.get(3),
                allowed_roles: r.get(4),
                approved: r.get(5),
                created_at: r.get(6),
            })
            .collect())
    }

    pub async fn propose_view(
        &self,
        actor: &str,
        name: &str,
        sql: &str,
        description: &str,
        allowed_roles: &[String],
    ) -> Result<ViewInfo, DbError> {
        let name = validate_identifier(name, "view name")?;
        validate_readonly_query(sql)?;
        let roles = if allowed_roles.is_empty() {
            vec!["admin".to_string(), "tag:eng".to_string()]
        } else {
            allowed_roles.to_vec()
        };
        let client =
            self.admin_pool.get().await.map_err(|e| DbError::Unavailable(e.to_string()))?;
        let row = client
            .query_one(
                "INSERT INTO public.datalake_views (name, sql_query, description, proposed_by, allowed_roles, approved) \
                 VALUES ($1, $2, $3, $4, $5, false) \
                 ON CONFLICT (name) DO UPDATE SET \
                     sql_query = EXCLUDED.sql_query, \
                     description = EXCLUDED.description, \
                     allowed_roles = EXCLUDED.allowed_roles, \
                     approved = false \
                 RETURNING name, sql_query, description, proposed_by, allowed_roles, approved, created_at::text",
                &[&name, &sql.trim(), &description, &actor, &roles],
            )
            .await
            .map_err(map_pg_err)?;
        self.write_audit(actor, "propose_view", &name, "pending").await;
        Ok(ViewInfo {
            name: row.get(0),
            sql_query: row.get(1),
            description: row.get(2),
            proposed_by: row.get(3),
            allowed_roles: row.get(4),
            approved: row.get(5),
            created_at: row.get(6),
        })
    }

    pub async fn approve_view(&self, actor: &str, name: &str) -> Result<ViewInfo, DbError> {
        let client =
            self.admin_pool.get().await.map_err(|e| DbError::Unavailable(e.to_string()))?;
        let row = client
            .query_opt(
                "UPDATE public.datalake_views SET approved = true WHERE name = $1 \
                 RETURNING name, sql_query, description, proposed_by, allowed_roles, approved, created_at::text",
                &[&name],
            )
            .await
            .map_err(map_pg_err)?
            .ok_or_else(|| DbError::UnknownView(name.to_string()))?;
        self.write_audit(actor, "approve_view", name, "approved").await;
        Ok(ViewInfo {
            name: row.get(0),
            sql_query: row.get(1),
            description: row.get(2),
            proposed_by: row.get(3),
            allowed_roles: row.get(4),
            approved: row.get(5),
            created_at: row.get(6),
        })
    }

    pub async fn list_audit(&self, limit: u32) -> Result<Vec<AuditEntry>, DbError> {
        let cap = limit.clamp(1, 500) as i64;
        let client =
            self.admin_pool.get().await.map_err(|e| DbError::Unavailable(e.to_string()))?;
        let rows = client
            .query(
                "SELECT id::bigint, actor, action, target, status, created_at::text \
                 FROM public.audit_log ORDER BY id DESC LIMIT $1",
                &[&cap],
            )
            .await
            .map_err(map_pg_err)?;
        Ok(rows
            .into_iter()
            .map(|r| AuditEntry {
                id: r.get(0),
                actor: r.get(1),
                action: r.get(2),
                target: r.get(3),
                status: r.get(4),
                created_at: r.get(5),
            })
            .collect())
    }

    pub async fn migrate_app(
        &self,
        actor: &str,
        slug: &str,
        migrations: &[MigrationSpec],
        dry_run: bool,
        allow_destructive: bool,
        snapshot_dir: &Path,
    ) -> Result<MigrationResult, DbError> {
        let schema = self.ensure_app(slug).await?;
        let mut sorted = migrations.to_vec();
        sorted.sort_by_key(|m| m.version);

        for m in &sorted {
            let actual = sha256_hex(&m.sql);
            if !m.sha256.is_empty() && m.sha256 != actual {
                return Err(DbError::ConstraintViolation(format!(
                    "checksum mismatch for migration {} ({})",
                    m.version, m.name
                )));
            }
            validate_migration_sql(&m.sql, allow_destructive)?;
        }

        let mut client =
            self.admin_pool.get().await.map_err(|e| DbError::Unavailable(e.to_string()))?;

        let existing = client
            .query(
                &format!("SELECT version, sha256 FROM {schema}.schema_migrations ORDER BY version"),
                &[],
            )
            .await
            .map_err(map_pg_err)?;
        let mut applied_map = std::collections::HashMap::<i32, String>::new();
        for r in existing {
            applied_map.insert(r.get(0), r.get(1));
        }

        let mut pending = Vec::new();
        for m in &sorted {
            let hash = sha256_hex(&m.sql);
            if let Some(prev) = applied_map.get(&(m.version as i32)) {
                if !prev.is_empty() && prev != &hash {
                    return Err(DbError::ConstraintViolation(format!(
                        "migration {} ({}) was mutated after it was already applied",
                        m.version, m.name
                    )));
                }
            } else {
                pending.push((m, hash));
            }
        }

        if pending.is_empty() {
            return Ok(MigrationResult { schema, applied_versions: vec![], staged: dry_run });
        }

        if allow_destructive && !dry_run {
            let _ = self.snapshot_schema(slug, snapshot_dir).await?;
        }

        if dry_run {
            let stage_schema = format!("{schema}__stage");
            client
                .batch_execute(&format!(
                    "DROP SCHEMA IF EXISTS {stage_schema} CASCADE; \
                     CREATE SCHEMA {stage_schema};"
                ))
                .await
                .map_err(map_pg_err)?;
            let _ = client
                .execute(
                    "INSERT INTO public.datalake_staging_clones (stage_schema, source_schema) \
                     VALUES ($1, $2) ON CONFLICT (stage_schema) DO UPDATE SET created_at = now()",
                    &[&stage_schema, &schema],
                )
                .await;

            // Bounded data clone into __stage to catch dirty-row / backfill failures safely
            let tables = client
                .query(
                    "SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY tablename",
                    &[&schema],
                )
                .await
                .map_err(map_pg_err)?;
            for row in tables {
                let tbl: String = row.get(0);
                let clone_sql = format!(
                    "CREATE TABLE {stage_schema}.{tbl} (LIKE {schema}.{tbl} INCLUDING ALL); \
                     INSERT INTO {stage_schema}.{tbl} SELECT * FROM {schema}.{tbl} LIMIT 5000;"
                );
                if let Err(e) = client.batch_execute(&clone_sql).await {
                    let _ = Self::cleanup_stage_schema(&client, &stage_schema).await;
                    return Err(map_pg_err(e));
                }
            }

            // Apply pending DDL inside __stage
            {
                let tx = client.transaction().await.map_err(map_pg_err)?;
                if let Err(e) = tx
                    .batch_execute(&format!(
                        "SET LOCAL search_path = {stage_schema}, pg_catalog; \
                         SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '15s';"
                    ))
                    .await
                {
                    let _ = tx.rollback().await;
                    let _ = Self::cleanup_stage_schema(&client, &stage_schema).await;
                    return Err(map_pg_err(e));
                }
                for (m, _) in &pending {
                    if let Err(e) = tx.batch_execute(&m.sql).await {
                        let _ = tx.rollback().await;
                        let _ = Self::cleanup_stage_schema(&client, &stage_schema).await;
                        return Err(map_pg_err(e));
                    }
                }
                tx.commit().await.map_err(map_pg_err)?;
            }
            let _ = Self::cleanup_stage_schema(&client, &stage_schema).await;

            // Check downstream approved datalake_views against the real live DDL in a rolled-back tx
            let views = self.list_views().await?;
            let tx = client.transaction().await.map_err(map_pg_err)?;
            tx.batch_execute(&format!(
                "SET LOCAL search_path = {schema}, pg_catalog; \
                 SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '15s';"
            ))
            .await
            .map_err(map_pg_err)?;
            for (m, _) in &pending {
                tx.batch_execute(&m.sql).await.map_err(map_pg_err)?;
            }
            Self::verify_views_in_tx(&tx, &views).await?;
            tx.rollback().await.map_err(map_pg_err)?;

            return Ok(MigrationResult {
                schema,
                applied_versions: pending.iter().map(|(m, _)| m.version).collect(),
                staged: true,
            });
        }

        // Live apply inside a single atomic transaction + downstream view compat guard
        let views = self.list_views().await?;
        let tx = client.transaction().await.map_err(map_pg_err)?;
        tx.batch_execute(&format!(
            "SET LOCAL search_path = {schema}, pg_catalog; \
             SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '15s';"
        ))
        .await
        .map_err(map_pg_err)?;

        let mut applied_versions = Vec::new();
        for (m, hash) in &pending {
            tx.batch_execute(&m.sql).await.map_err(map_pg_err)?;
            tx.execute(
                &format!(
                    "INSERT INTO {schema}.schema_migrations (version, name, sha256) VALUES ($1, $2, $3)"
                ),
                &[&(m.version as i32), &m.name, hash],
            )
            .await
            .map_err(map_pg_err)?;
            applied_versions.push(m.version);
        }

        tx.batch_execute(&format!(
            "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA {schema} TO {schema}_rw; \
             GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA {schema} TO {schema}_rw; \
             GRANT SELECT ON ALL TABLES IN SCHEMA {schema} TO datalake_ro;"
        ))
        .await
        .map_err(map_pg_err)?;

        Self::verify_views_in_tx(&tx, &views).await?;
        tx.commit().await.map_err(map_pg_err)?;

        self.write_audit(actor, "migrate_app", &schema, "ok").await;
        Ok(MigrationResult { schema, applied_versions, staged: false })
    }

    async fn verify_views_in_tx(
        tx: &tokio_postgres::Transaction<'_>,
        views: &[ViewInfo],
    ) -> Result<(), DbError> {
        for v in views.iter().filter(|v| v.approved) {
            let check_sql = format!("SELECT * FROM ({}) AS _holon_compat LIMIT 0", v.sql_query);
            if let Err(e) = tx.prepare(&check_sql).await {
                return Err(DbError::ConstraintViolation(format!(
                    "migration breaks approved view '{}': {}",
                    v.name,
                    format_pg_err(&e)
                )));
            }
        }
        Ok(())
    }

    async fn cleanup_stage_schema(
        client: &tokio_postgres::Client,
        stage_schema: &str,
    ) -> Result<(), DbError> {
        client
            .batch_execute(&format!("DROP SCHEMA IF EXISTS {stage_schema} CASCADE"))
            .await
            .map_err(map_pg_err)?;
        let _ = client
            .execute(
                "DELETE FROM public.datalake_staging_clones WHERE stage_schema = $1",
                &[&stage_schema],
            )
            .await;
        Ok(())
    }

    pub async fn inspect_schema(&self, slug: &str) -> Result<SchemaInspection, DbError> {
        let schema = schema_for_app(slug)?;
        let client =
            self.admin_pool.get().await.map_err(|e| DbError::Unavailable(e.to_string()))?;

        let archived = client
            .query_opt(
                "SELECT archived FROM public.datalake_app_registry WHERE slug = $1",
                &[&slug],
            )
            .await
            .map_err(map_pg_err)?
            .map(|r| r.get::<_, bool>(0))
            .unwrap_or(false);

        let tbl_rows = client
            .query(
                "SELECT c.relname::text, c.reltuples::bigint, pg_total_relation_size(c.oid)::bigint \
                 FROM pg_class c \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = $1 AND c.relkind IN ('r','p') \
                 ORDER BY c.relname",
                &[&schema],
            )
            .await
            .map_err(map_pg_err)?;

        let mut tables = Vec::with_capacity(tbl_rows.len());
        for r in tbl_rows {
            let name: String = r.get(0);
            let approx: i64 = r.get(1);
            let bytes: i64 = r.get(2);
            let exact: i64 = client
                .query_one(&format!("SELECT count(*)::bigint FROM {schema}.{name}"), &[])
                .await
                .map(|cr| cr.get(0))
                .unwrap_or(approx.max(0));
            tables.push(TableStats {
                name,
                engine: "heap".to_string(),
                row_count: exact.max(0) as u64,
                bytes: bytes.max(0) as u64,
            });
        }

        let applied_versions = client
            .query(&format!("SELECT version FROM {schema}.schema_migrations ORDER BY version"), &[])
            .await
            .map(|rows| rows.into_iter().map(|r| r.get::<_, i32>(0) as u32).collect())
            .unwrap_or_default();

        let views = self.list_views().await.unwrap_or_default();
        let needle = format!("{schema}.");
        let dependent_views = views
            .into_iter()
            .filter(|v| v.sql_query.to_lowercase().contains(&needle))
            .map(|v| v.name)
            .collect();

        Ok(SchemaInspection {
            schema,
            engine: EngineKind::Postgres,
            archived,
            applied_versions,
            tables,
            dependent_views,
        })
    }

    pub async fn snapshot_schema(&self, slug: &str, dir: &Path) -> Result<SnapshotInfo, DbError> {
        let schema = schema_for_app(slug)?;
        std::fs::create_dir_all(dir)
            .map_err(|e| DbError::Unavailable(format!("snapshot mkdir failed: {e}")))?;
        let client =
            self.admin_pool.get().await.map_err(|e| DbError::Unavailable(e.to_string()))?;

        let rows = client
            .query(
                &format!(
                    "SELECT json_build_object('id', id, 'version', version, 'kind', kind, 'owner', owner, 'data', data, 'created_at', created_at)::text \
                     FROM {schema}.records ORDER BY id"
                ),
                &[],
            )
            .await
            .unwrap_or_default();

        let mut buf = String::new();
        let row_count = rows.len() as u64;
        for r in rows {
            buf.push_str(r.get::<_, String>(0).as_str());
            buf.push('\n');
        }
        let ts = jiff::Timestamp::now().as_second();
        let path = dir.join(format!("{schema}-pg-{ts}.jsonl"));
        std::fs::write(&path, buf.as_bytes())
            .map_err(|e| DbError::Unavailable(format!("snapshot write failed: {e}")))?;

        Ok(SnapshotInfo {
            schema,
            path: path.display().to_string(),
            row_count,
            bytes: buf.len() as u64,
        })
    }

    pub async fn archive_app(
        &self,
        actor: &str,
        slug: &str,
        snapshot_dir: &Path,
    ) -> Result<SnapshotInfo, DbError> {
        let schema = schema_for_app(slug)?;
        let snap = self.snapshot_schema(slug, snapshot_dir).await?;
        let client =
            self.admin_pool.get().await.map_err(|e| DbError::Unavailable(e.to_string()))?;
        client
            .batch_execute(&format!(
                "REVOKE INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA {schema} FROM {schema}_rw;"
            ))
            .await
            .map_err(map_pg_err)?;
        let _ = client
            .execute(
                "INSERT INTO public.datalake_app_registry (slug, engine, schema_name, archived, updated_at) \
                 VALUES ($1, 'postgres', $2, true, now()) \
                 ON CONFLICT (slug) DO UPDATE SET archived = true, updated_at = now()",
                &[&slug, &schema],
            )
            .await;
        self.write_audit(actor, "archive_app", &schema, "ok").await;
        Ok(snap)
    }

    pub async fn purge_app(
        &self,
        actor: &str,
        slug: &str,
        confirm_slug: &str,
        snapshot_dir: &Path,
    ) -> Result<SnapshotInfo, DbError> {
        if slug != confirm_slug {
            return Err(DbError::InvalidQuery(
                "purge-app requires confirm_slug to match slug".to_string(),
            ));
        }
        let schema = schema_for_app(slug)?;
        let snap = self.snapshot_schema(slug, snapshot_dir).await?;
        let client =
            self.admin_pool.get().await.map_err(|e| DbError::Unavailable(e.to_string()))?;
        client
            .batch_execute(&format!(
                "DROP SCHEMA IF EXISTS {schema} CASCADE; \
                 DROP ROLE IF EXISTS {schema}_rw; \
                 DROP ROLE IF EXISTS {schema}_owner;"
            ))
            .await
            .map_err(map_pg_err)?;
        let _ = client
            .execute("DELETE FROM public.datalake_app_registry WHERE slug = $1", &[&slug])
            .await;
        self.write_audit(actor, "purge_app", &schema, "ok").await;
        Ok(snap)
    }

    pub async fn cleanup(
        &self,
        actor: &str,
        opts: &CleanupOptions,
        active_slugs: &[String],
        snapshot_dir: &Path,
    ) -> Result<CleanupReport, DbError> {
        let client =
            self.admin_pool.get().await.map_err(|e| DbError::Unavailable(e.to_string()))?;
        let stage_ttl = opts.stage_ttl_secs.unwrap_or(3600) as i64;
        let audit_days = opts.audit_retention_days.unwrap_or(30) as i64;

        // 1. Stale __stage clones
        let stage_rows = client
            .query(
                "SELECT nspname FROM pg_namespace n \
                 LEFT JOIN public.datalake_staging_clones s ON s.stage_schema = n.nspname \
                 WHERE n.nspname LIKE 'app\\_%\\_\\_stage' \
                 AND (s.created_at IS NULL OR s.created_at < now() - ($1::bigint * interval '1 second'))",
                &[&stage_ttl],
            )
            .await
            .map_err(map_pg_err)?;
        let mut dropped_stages = Vec::new();
        for r in stage_rows {
            let st: String = r.get(0);
            if !opts.dry_run {
                let _ = Self::cleanup_stage_schema(&client, &st).await;
            }
            dropped_stages.push(st);
        }

        // 2. Prune old audit_log rows
        let pruned_audit_rows = if opts.dry_run {
            client
                .query_one(
                    "SELECT count(*)::bigint FROM public.audit_log WHERE created_at < now() - ($1::bigint * interval '1 day')",
                    &[&audit_days],
                )
                .await
                .map(|r| r.get::<_, i64>(0).max(0) as u64)
                .unwrap_or(0)
        } else {
            client
                .execute(
                    "DELETE FROM public.audit_log WHERE created_at < now() - ($1::bigint * interval '1 day')",
                    &[&audit_days],
                )
                .await
                .unwrap_or(0)
        };

        // 3. Optionally soft-archive unreferenced app_* schemas
        let mut archived_schemas = Vec::new();
        if opts.archive_unreferenced && !active_slugs.is_empty() {
            let active_schemas: Vec<String> =
                active_slugs.iter().filter_map(|s| schema_for_app(s).ok()).collect();
            let app_rows = client
                .query(
                    "SELECT nspname FROM pg_namespace WHERE nspname LIKE 'app\\_%' AND nspname NOT LIKE '%\\_\\_stage'",
                    &[],
                )
                .await
                .map_err(map_pg_err)?;
            for r in app_rows {
                let schema: String = r.get(0);
                if !active_schemas.contains(&schema) {
                    let slug = schema.trim_start_matches("app_").replace('_', "-");
                    if !opts.dry_run {
                        let _ = self.archive_app(actor, &slug, snapshot_dir).await;
                    }
                    archived_schemas.push(schema);
                }
            }
        }

        // 4. ANALYZE live app_* schemas
        let mut analyzed_schemas = Vec::new();
        if !opts.dry_run {
            let _ = client
                .batch_execute("ANALYZE public.audit_log; ANALYZE public.datalake_views;")
                .await;
            let schemas = client
                .query(
                    "SELECT nspname FROM pg_namespace WHERE nspname LIKE 'app\\_%' AND nspname NOT LIKE '%\\_\\_stage'",
                    &[],
                )
                .await
                .unwrap_or_default();
            for r in schemas {
                let s: String = r.get(0);
                let _ = client.batch_execute(&format!("ANALYZE {s}.records;")).await;
                analyzed_schemas.push(s);
            }
        }

        Ok(CleanupReport { dropped_stages, pruned_audit_rows, archived_schemas, analyzed_schemas })
    }

    pub async fn list_app_schemas(&self) -> Vec<String> {
        let Ok(client) = self.admin_pool.get().await else { return vec![] };
        client
            .query(
                "SELECT schema_name FROM information_schema.schemata \
                 WHERE schema_name LIKE 'app\\_%' AND schema_name NOT LIKE '%\\_\\_stage' \
                 ORDER BY schema_name",
                &[],
            )
            .await
            .map(|rows| rows.into_iter().map(|r| r.get(0)).collect())
            .unwrap_or_default()
    }
}

async fn run_statement_in_tx(
    tx: &tokio_postgres::Transaction<'_>,
    sql: &str,
    pg_values: Vec<SqlValue>,
) -> Result<ResultSet, DbError> {
    let stmt = tx.prepare(sql).await.map_err(map_pg_err)?;
    let boxed: Vec<PgParam> = pg_values.into_iter().map(PgParam).collect();
    let refs: Vec<&(dyn ToSql + Sync)> = boxed.iter().map(|p| p as &(dyn ToSql + Sync)).collect();
    if stmt.columns().is_empty() {
        let affected = tx.execute(&stmt, &refs).await.map_err(map_pg_err)?;
        Ok(ResultSet { columns: vec![], rows: vec![], rows_affected: affected, truncated: false })
    } else {
        let rows = tx.query(&stmt, &refs).await.map_err(map_pg_err)?;
        let affected = rows.len() as u64;
        rows_to_result_set(&rows, affected, None)
    }
}

fn rows_to_result_set(
    rows: &[Row],
    rows_affected: u64,
    cap: Option<u32>,
) -> Result<ResultSet, DbError> {
    let columns = rows
        .first()
        .map(|r| r.columns().iter().map(|c| c.name().to_string()).collect::<Vec<_>>())
        .unwrap_or_default();

    let (limit, truncated) = match cap {
        Some(c) if rows.len() > c as usize => (c as usize, true),
        _ => (rows.len(), false),
    };

    let mut out_rows = Vec::with_capacity(limit);
    for r in rows.iter().take(limit) {
        let mut cells = Vec::with_capacity(r.columns().len());
        for (i, col) in r.columns().iter().enumerate() {
            cells.push(pg_cell_to_sql_value(r, i, col.type_()));
        }
        out_rows.push(cells);
    }

    Ok(ResultSet { columns, rows: out_rows, rows_affected, truncated })
}

fn pg_cell_to_sql_value(row: &Row, idx: usize, ty: &Type) -> SqlValue {
    if let Ok(None) = row.try_get::<_, Option<PgRawPresence>>(idx) {
        return SqlValue::Null;
    }
    match *ty {
        Type::BOOL => row
            .try_get::<_, Option<bool>>(idx)
            .ok()
            .flatten()
            .map_or(SqlValue::Null, SqlValue::Boolean),
        Type::INT2 => row
            .try_get::<_, Option<i16>>(idx)
            .ok()
            .flatten()
            .map_or(SqlValue::Null, |v| SqlValue::Int64(v as i64)),
        Type::INT4 => row
            .try_get::<_, Option<i32>>(idx)
            .ok()
            .flatten()
            .map_or(SqlValue::Null, |v| SqlValue::Int64(v as i64)),
        Type::INT8 => row
            .try_get::<_, Option<i64>>(idx)
            .ok()
            .flatten()
            .map_or(SqlValue::Null, SqlValue::Int64),
        Type::FLOAT4 => row
            .try_get::<_, Option<f32>>(idx)
            .ok()
            .flatten()
            .map_or(SqlValue::Null, |v| SqlValue::Float64(v as f64)),
        Type::FLOAT8 => row
            .try_get::<_, Option<f64>>(idx)
            .ok()
            .flatten()
            .map_or(SqlValue::Null, SqlValue::Float64),
        Type::BYTEA => row
            .try_get::<_, Option<Vec<u8>>>(idx)
            .ok()
            .flatten()
            .map_or(SqlValue::Null, SqlValue::Bytes),
        Type::TIMESTAMPTZ => row
            .try_get::<_, Option<PgTimestamptzText>>(idx)
            .ok()
            .flatten()
            .map_or(SqlValue::Null, |v| SqlValue::Text(v.0)),
        Type::UUID => row
            .try_get::<_, Option<PgUuidText>>(idx)
            .ok()
            .flatten()
            .map_or(SqlValue::Null, |v| SqlValue::Text(v.0)),
        Type::JSON | Type::JSONB => row
            .try_get::<_, Option<PgJsonText>>(idx)
            .ok()
            .flatten()
            .map_or(SqlValue::Null, |v| SqlValue::Json(v.0)),
        _ => row
            .try_get::<_, Option<String>>(idx)
            .ok()
            .flatten()
            .map_or(SqlValue::Null, SqlValue::Text),
    }
}

struct PgRawPresence;
impl<'a> tokio_postgres::types::FromSql<'a> for PgRawPresence {
    fn from_sql(
        _ty: &Type,
        _raw: &'a [u8],
    ) -> Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        Ok(PgRawPresence)
    }
    fn accepts(_ty: &Type) -> bool {
        true
    }
}

struct PgTimestamptzText(String);
impl<'a> tokio_postgres::types::FromSql<'a> for PgTimestamptzText {
    fn from_sql(
        _ty: &Type,
        raw: &'a [u8],
    ) -> Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        if raw.len() != 8 {
            return Err("invalid TIMESTAMPTZ binary len".into());
        }
        let pg_micros = i64::from_be_bytes(raw.try_into()?);
        // Postgres epoch 2000-01-01T00:00:00Z = 946_684_800 Unix seconds
        let base = jiff::Timestamp::from_second(946_684_800)?;
        let ts = base.checked_add(jiff::SignedDuration::from_micros(pg_micros))?;
        Ok(PgTimestamptzText(ts.to_string()))
    }
    fn accepts(ty: &Type) -> bool {
        *ty == Type::TIMESTAMPTZ
    }
}

struct PgUuidText(String);
impl<'a> tokio_postgres::types::FromSql<'a> for PgUuidText {
    fn from_sql(
        _ty: &Type,
        raw: &'a [u8],
    ) -> Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        if raw.len() != 16 {
            return Err("invalid UUID binary len".into());
        }
        let h = hex::encode(raw);
        Ok(PgUuidText(format!(
            "{}-{}-{}-{}-{}",
            &h[0..8],
            &h[8..12],
            &h[12..16],
            &h[16..20],
            &h[20..32]
        )))
    }
    fn accepts(ty: &Type) -> bool {
        *ty == Type::UUID
    }
}

struct PgJsonText(String);
impl<'a> tokio_postgres::types::FromSql<'a> for PgJsonText {
    fn from_sql(
        ty: &Type,
        raw: &'a [u8],
    ) -> Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        let slice = if *ty == Type::JSONB {
            if raw.is_empty() || raw[0] != 1 {
                return Err("unsupported JSONB version byte".into());
            }
            &raw[1..]
        } else {
            raw
        };
        Ok(PgJsonText(String::from_utf8(slice.to_vec())?))
    }
    fn accepts(ty: &Type) -> bool {
        *ty == Type::JSON || *ty == Type::JSONB
    }
}

fn row_to_json_record(row: &[SqlValue]) -> Result<JsonRecord, DbError> {
    if row.len() < 6 {
        return Err(DbError::Unavailable("unexpected records row column count".to_string()));
    }
    let id = match &row[0] {
        SqlValue::Int64(n) => *n,
        _ => 0,
    };
    let version = match &row[1] {
        SqlValue::Int64(n) => *n as i32,
        _ => 1,
    };
    let get_s = |v: &SqlValue| match v {
        SqlValue::Text(s) | SqlValue::Json(s) => s.clone(),
        _ => String::new(),
    };
    Ok(JsonRecord {
        id,
        version,
        kind: get_s(&row[2]),
        owner: get_s(&row[3]),
        data_json: get_s(&row[4]),
        created_at: get_s(&row[5]),
    })
}

fn format_pg_err(e: &tokio_postgres::Error) -> String {
    if let Some(db) = e.as_db_error() {
        format!("{}: {}", db.code().code(), db.message())
    } else {
        e.to_string()
    }
}

fn map_pg_err(e: tokio_postgres::Error) -> DbError {
    if let Some(db) = e.as_db_error() {
        let code = db.code().code();
        let msg = db.message().to_string();
        if code.starts_with("23") {
            return DbError::ConstraintViolation(msg);
        }
        if code == "42501" {
            return DbError::Unauthorized;
        }
        if code == "57014" || code == "55P03" {
            return DbError::Timeout;
        }
        return DbError::InvalidQuery(format!("{code}: {msg}"));
    }
    DbError::Unavailable(e.to_string())
}
