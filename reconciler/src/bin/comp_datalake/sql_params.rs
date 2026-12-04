use std::collections::HashMap;

use sha2::{Digest, Sha256};

use crate::types::{DbError, Param, SqlValue};

pub const DEFAULT_MAX_ROWS: u32 = 1000;
pub const HARD_MAX_ROWS: u32 = 10_000;

pub fn effective_max_rows(requested: Option<u32>) -> Result<u32, DbError> {
    let cap = requested.unwrap_or(DEFAULT_MAX_ROWS);
    if cap == 0 || cap > HARD_MAX_ROWS {
        return Err(DbError::ResultTooLarge(format!(
            "max-rows must be between 1 and {HARD_MAX_ROWS}, got {cap}"
        )));
    }
    Ok(cap)
}

pub fn validate_slug(slug: &str) -> Result<String, DbError> {
    let trimmed = slug.trim();
    if trimmed.is_empty()
        || trimmed.len() > 48
        || !trimmed.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(DbError::InvalidQuery(format!("invalid app slug: {slug:?}")));
    }
    Ok(trimmed.to_string())
}

pub fn schema_for_app(slug: &str) -> Result<String, DbError> {
    let clean_slug = validate_slug(slug)?;
    let clean: String = clean_slug
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '_' })
        .collect();
    Ok(format!("app_{clean}"))
}

pub fn validate_identifier(name: &str, kind: &str) -> Result<String, DbError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || !trimmed.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    {
        return Err(DbError::InvalidQuery(format!("{kind} must match [a-z0-9_]+")));
    }
    Ok(trimmed.to_string())
}

pub fn sha256_hex(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

pub fn validate_migration_sql(sql: &str, allow_destructive: bool) -> Result<(), DbError> {
    let stripped = strip_sql_literals_and_comments(sql);
    let upper = stripped.to_uppercase();

    for forbidden in [
        "CREATE DATABASE",
        "DROP DATABASE",
        "CREATE ROLE",
        "ALTER ROLE",
        "DROP ROLE",
        "CREATE USER",
        "ALTER USER",
        "DROP USER",
        "CREATE EXTENSION",
        "RESET ROLE",
        "SET ROLE",
        "PUBLIC.",
        "PG_CATALOG.",
        "INFORMATION_SCHEMA.",
        "SYSTEM.",
    ] {
        if upper.contains(forbidden) {
            return Err(DbError::InvalidQuery(format!(
                "migration contains disallowed statement or qualified system schema: {forbidden}"
            )));
        }
    }

    if upper.contains("APP_") {
        return Err(DbError::InvalidQuery(
            "migrations must use unqualified table names inside the app schema (do not prefix with app_<slug>.)"
                .to_string(),
        ));
    }

    if !allow_destructive && has_destructive_ddl(&upper) {
        return Err(DbError::InvalidQuery(
            "destructive DDL (DROP/TRUNCATE/DROP COLUMN) requires allow_destructive=true"
                .to_string(),
        ));
    }

    Ok(())
}

pub fn has_destructive_ddl(stripped_upper_sql: &str) -> bool {
    const DESTRUCTIVE: &[&str] = &["DROP TABLE", "DROP VIEW", "DROP COLUMN", "TRUNCATE"];
    DESTRUCTIVE.iter().any(|kw| stripped_upper_sql.contains(kw))
}

pub fn validate_readonly_query(sql: &str) -> Result<(), DbError> {
    let trimmed = sql.trim().trim_end_matches(';').trim();
    if trimmed.is_empty() {
        return Err(DbError::InvalidQuery("empty query".to_string()));
    }
    let stripped = strip_sql_literals_and_comments(trimmed);
    if stripped.contains(';') {
        return Err(DbError::InvalidQuery(
            "stacked multi-statement SQL is not allowed".to_string(),
        ));
    }
    let upper = stripped.trim_start().to_uppercase();
    if !(upper.starts_with("SELECT ")
        || upper.starts_with("SELECT\n")
        || upper.starts_with("WITH ")
        || upper.starts_with("WITH\n")
        || upper.starts_with("EXPLAIN "))
    {
        return Err(DbError::InvalidQuery(
            "read-only query must start with SELECT, WITH, or EXPLAIN".to_string(),
        ));
    }
    for kw in [
        "INSERT ",
        "UPDATE ",
        "DELETE ",
        "DROP ",
        "ALTER ",
        "TRUNCATE ",
        "CREATE ",
        "GRANT ",
        "REVOKE ",
        "RESET ROLE",
        "SET ROLE",
        "DO ",
        "QUERY_TO_XML",
        "DBLINK",
    ] {
        if upper.contains(kw) {
            return Err(DbError::InvalidQuery(format!(
                "disallowed keyword in read-only query: {}",
                kw.trim()
            )));
        }
    }
    Ok(())
}

pub fn validate_single_app_statement(sql: &str) -> Result<(), DbError> {
    let trimmed = sql.trim().trim_end_matches(';').trim();
    if trimmed.is_empty() {
        return Err(DbError::InvalidQuery("empty SQL statement".to_string()));
    }
    let stripped = strip_sql_literals_and_comments(trimmed);
    if stripped.contains(';') {
        return Err(DbError::InvalidQuery(
            "stacked statements with ';' are disallowed; use execute-batch".to_string(),
        ));
    }
    let upper = stripped.to_uppercase();
    for forbidden in ["RESET ROLE", "SET ROLE", "SET SESSION", "DO ", "QUERY_TO_XML", "CREATE ROLE"]
    {
        if upper.contains(forbidden) {
            return Err(DbError::InvalidQuery(format!("disallowed SQL construct: {forbidden}")));
        }
    }
    Ok(())
}

/// Replaces named `:param` placeholders with Postgres `$1..$N` or ClickHouse `{p_name:Type}`,
/// preserving string literals, quoted identifiers, comments, and `::type` casts.
pub enum Dialect {
    Postgres,
    ClickHouse,
}

pub struct BoundSql {
    pub sql: String,
    pub pg_values: Vec<SqlValue>,
    pub ch_params: Vec<(String, String)>,
}

pub fn bind_named_params(
    sql: &str,
    params: &[Param],
    dialect: Dialect,
) -> Result<BoundSql, DbError> {
    let trimmed = sql.trim().trim_end_matches(';');
    let mut by_name: HashMap<&str, &SqlValue> = HashMap::with_capacity(params.len());
    for p in params {
        by_name.insert(p.name.as_str(), &p.value);
    }

    let bytes = trimmed.as_bytes();
    let mut out = String::with_capacity(trimmed.len() + 16);
    let mut pg_positions: HashMap<String, usize> = HashMap::new();
    let mut pg_values = Vec::new();
    let mut ch_params: Vec<(String, String)> = Vec::new();
    let mut ch_seen: HashMap<String, bool> = HashMap::new();

    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        // Single-quoted literal
        if b == b'\'' {
            out.push('\'');
            i += 1;
            while i < bytes.len() {
                let c = bytes[i] as char;
                out.push(c);
                i += 1;
                if c == '\'' {
                    if i < bytes.len() && bytes[i] == b'\'' {
                        out.push('\'');
                        i += 1;
                    } else {
                        break;
                    }
                }
            }
            continue;
        }
        // Double-quoted identifier
        if b == b'"' {
            out.push('"');
            i += 1;
            while i < bytes.len() {
                let c = bytes[i] as char;
                out.push(c);
                i += 1;
                if c == '"' {
                    break;
                }
            }
            continue;
        }
        // Line comment
        if b == b'-' && i + 1 < bytes.len() && bytes[i + 1] == b'-' {
            while i < bytes.len() && bytes[i] != b'\n' {
                out.push(bytes[i] as char);
                i += 1;
            }
            continue;
        }
        // Block comment
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            out.push_str("/*");
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                out.push(bytes[i] as char);
                i += 1;
            }
            if i + 1 < bytes.len() {
                out.push_str("*/");
                i += 2;
            }
            continue;
        }
        // Postgres `::type` cast
        if b == b':' && i + 1 < bytes.len() && bytes[i + 1] == b':' {
            out.push_str("::");
            i += 2;
            continue;
        }
        // Named placeholder `:ident`
        if b == b':'
            && i + 1 < bytes.len()
            && (bytes[i + 1].is_ascii_alphabetic() || bytes[i + 1] == b'_')
        {
            let start = i + 1;
            let mut end = start;
            while end < bytes.len() && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_') {
                end += 1;
            }
            let name = &trimmed[start..end];
            let val = by_name.get(name).copied().ok_or_else(|| {
                DbError::InvalidQuery(format!("missing named SQL parameter ':{name}'"))
            })?;
            match dialect {
                Dialect::Postgres => {
                    let pos = if let Some(&existing) = pg_positions.get(name) {
                        existing
                    } else {
                        pg_values.push((*val).clone());
                        let p = pg_values.len();
                        pg_positions.insert(name.to_string(), p);
                        p
                    };
                    out.push('$');
                    out.push_str(&pos.to_string());
                }
                Dialect::ClickHouse => {
                    let param_key = format!("p_{name}");
                    let (ch_type, ch_str) = sql_value_for_clickhouse(val)?;
                    if matches!(val, SqlValue::Null) {
                        out.push_str("NULL");
                    } else {
                        out.push_str(&format!("{{{param_key}:{ch_type}}}"));
                        if !ch_seen.contains_key(&param_key) {
                            ch_seen.insert(param_key.clone(), true);
                            ch_params.push((param_key, ch_str));
                        }
                    }
                }
            }
            i = end;
            continue;
        }

        // Handle UTF-8 char step cleanly
        let ch = trimmed[i..]
            .chars()
            .next()
            .ok_or_else(|| DbError::InvalidQuery("invalid UTF-8 sequence in SQL".to_string()))?;
        out.push(ch);
        i += ch.len_utf8();
    }

    Ok(BoundSql { sql: out, pg_values, ch_params })
}

fn sql_value_for_clickhouse(v: &SqlValue) -> Result<(&'static str, String), DbError> {
    Ok(match v {
        SqlValue::Null => ("Nullable(String)", "\\N".to_string()),
        SqlValue::Boolean(b) => ("Bool", if *b { "true" } else { "false" }.to_string()),
        SqlValue::Int64(n) => ("Int64", n.to_string()),
        SqlValue::Float64(f) => ("Float64", f.to_string()),
        SqlValue::Text(s) | SqlValue::Json(s) => ("String", s.clone()),
        SqlValue::Bytes(b) => ("String", String::from_utf8_lossy(b).to_string()),
    })
}

fn strip_sql_literals_and_comments(sql: &str) -> String {
    let bytes = sql.as_bytes();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\'' {
            out.push(' ');
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\'' {
                    i += 1;
                    if i < bytes.len() && bytes[i] == b'\'' {
                        i += 1;
                    } else {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }
        if b == b'-' && i + 1 < bytes.len() && bytes[i + 1] == b'-' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            out.push(' ');
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            out.push(' ');
            continue;
        }
        out.push(b as char);
        i += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binds_postgres_and_preserves_casts_and_strings() {
        let params = vec![
            Param { name: "cat".into(), value: SqlValue::Text("Craft".into()) },
            Param { name: "min_id".into(), value: SqlValue::Int64(5) },
        ];
        let bound = bind_named_params(
            "SELECT ':cat'::text, data::jsonb FROM items WHERE cat = :cat AND id >= :min_id AND kind = :cat;",
            &params,
            Dialect::Postgres,
        )
        .unwrap();
        assert_eq!(
            bound.sql,
            "SELECT ':cat'::text, data::jsonb FROM items WHERE cat = $1 AND id >= $2 AND kind = $1"
        );
        assert_eq!(bound.pg_values.len(), 2);
    }

    #[test]
    fn binds_clickhouse_named_params() {
        let params = vec![Param { name: "cat".into(), value: SqlValue::Text("Infra".into()) }];
        let bound = bind_named_params(
            "SELECT id FROM records WHERE kind = :cat",
            &params,
            Dialect::ClickHouse,
        )
        .unwrap();
        assert_eq!(bound.sql, "SELECT id FROM records WHERE kind = {p_cat:String}");
        assert_eq!(bound.ch_params, vec![("p_cat".into(), "Infra".into())]);
    }

    #[test]
    fn rejects_stacked_queries_and_destructive_migrations() {
        assert!(validate_single_app_statement("SELECT 1; DROP TABLE x").is_err());
        assert!(validate_single_app_statement("SELECT ';' FROM items").is_ok());
        assert!(validate_migration_sql("DROP TABLE foo;", false).is_err());
        assert!(validate_migration_sql("DROP TABLE foo;", true).is_ok());
        assert!(validate_migration_sql("CREATE TABLE app_foo.bar (id INT);", false).is_err());
    }
}
