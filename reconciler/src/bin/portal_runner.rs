use axum::{
    extract::{Path as AxumPath, State},
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    net::SocketAddr,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
};
use tokio::net::TcpListener;

#[derive(Clone, Serialize)]
struct JobStatus {
    slug: String,
    stage: String,
    log: Vec<String>,
    url: Option<String>,
    error: Option<String>,
}

#[derive(Clone)]
struct AppState {
    repo_root: PathBuf,
    jobs: Arc<Mutex<HashMap<String, JobStatus>>>,
}

#[derive(Serialize)]
struct AppSummary {
    name: String,
    description: String,
    data_source: String,
    url: String,
    health: String,
    triggers: Vec<String>,
    walgit_commit: String,
}

#[derive(Deserialize)]
struct CreateAppRequest {
    slug: String,
    profile: Option<String>,
    prompt: String,
}

#[derive(Deserialize)]
struct EditAppRequest {
    prompt: String,
}

#[derive(Deserialize)]
struct CreateAgentRequest {
    slug: String,
    schedule: String,
    role: String,
    prompt: String,
}

fn git_head(root: &Path) -> String {
    Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .current_dir(root)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

fn check_health(port: u16) -> String {
    let addr = format!("127.0.0.1:{port}");
    if std::net::TcpStream::connect(&addr).is_ok() {
        "ok".to_string()
    } else {
        "down".to_string()
    }
}

fn push_job_log(state: &AppState, slug: &str, stage: &str, line: String) {
    let mut map = state.jobs.lock().unwrap();
    if let Some(job) = map.get_mut(slug) {
        job.stage = stage.to_string();
        job.log.push(line);
    }
}

fn fail_job(state: &AppState, slug: &str, stage: &str, err: String) {
    let mut map = state.jobs.lock().unwrap();
    if let Some(job) = map.get_mut(slug) {
        job.stage = stage.to_string();
        job.log.push(format!("[error] {err}"));
        job.error = Some(err);
    }
}

fn finish_job(state: &AppState, slug: &str, url: String) {
    let mut map = state.jobs.lock().unwrap();
    if let Some(job) = map.get_mut(slug) {
        job.stage = "deployed".to_string();
        job.url = Some(url);
    }
}

async fn list_apps(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let apps_dir = state.repo_root.join("apps");
    let commit = git_head(&state.repo_root);
    let mut apps = Vec::new();
    let tailnet_host =
        std::env::var("TAILNET_HOST").unwrap_or_else(|_| "csatapaci.tail3a9c.ts.net".to_string());

    if let Ok(entries) = fs::read_dir(&apps_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("toml") {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&path) else {
                continue;
            };
            let Ok(val) = toml::from_str::<toml::Value>(&raw) else {
                continue;
            };
            let name = val
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or_else(|| path.file_stem().and_then(|s| s.to_str()).unwrap_or("unknown"))
                .to_string();
            let port = val.get("port").and_then(|v| v.as_integer()).unwrap_or(0) as u16;
            let url = if name == "portal" {
                format!("https://{tailnet_host}")
            } else {
                format!("https://{tailnet_host}/apps/{name}")
            };

            let mut triggers = vec!["http".to_string()];
            if let Some(t) = val.get("triggers").and_then(|v| v.as_table()) {
                if t.contains_key("pump") {
                    triggers.push("pump".to_string());
                }
            }

            let description = val
                .get("config")
                .and_then(|c| c.get("prompt"))
                .and_then(|v| v.as_str())
                .unwrap_or("Holon managed workload")
                .to_string();
            let data_source = val
                .get("kv")
                .and_then(|v| v.as_str())
                .map(|kv| format!("kv:{kv}"))
                .unwrap_or_else(|| "shared-analytics".to_string());

            let health = if port > 0 { check_health(port) } else { "down".to_string() };
            if health != "ok" {
                continue;
            }

            apps.push(AppSummary {
                name,
                description,
                data_source,
                url,
                health,
                triggers,
                walgit_commit: commit.clone(),
            });
        }
    }

    apps.sort_by(|a, b| a.name.cmp(&b.name));
    Json(json!({ "apps": apps }))
}

fn strip_code_fences(raw: &str) -> String {
    let t = raw.trim();
    let without_start = t.strip_prefix("```rust").or_else(|| t.strip_prefix("```")).unwrap_or(t);
    without_start.strip_suffix("```").unwrap_or(without_start).trim().to_string()
}

fn port_for_slug(slug: &str) -> u16 {
    3100 + (slug.bytes().map(|b| b as u16).sum::<u16>() % 800)
}

struct AppRuntimeSpec {
    port: u16,
    artifact: String,
    static_dir: Option<String>,
    exists: bool,
}

fn read_existing_spec(repo_root: &Path, slug: &str) -> AppRuntimeSpec {
    let app_toml_path = repo_root.join("apps").join(format!("{slug}.toml"));
    if let Ok(raw) = fs::read_to_string(&app_toml_path) {
        if let Ok(val) = toml::from_str::<toml::Value>(&raw) {
            let port = val
                .get("port")
                .and_then(|v| v.as_integer())
                .map(|p| p as u16)
                .filter(|&p| p > 0)
                .unwrap_or_else(|| port_for_slug(slug));
            let artifact = val
                .get("artifact")
                .and_then(|v| v.as_str())
                .map(ToString::to_string)
                .unwrap_or_else(|| {
                    format!(
                        "components/{slug}-domain/target/wasm32-wasip2/release/{}_domain.wasm",
                        slug.replace('-', "_")
                    )
                });
            let static_dir =
                val.get("static_dir").and_then(|v| v.as_str()).map(ToString::to_string);
            return AppRuntimeSpec { port, artifact, static_dir, exists: true };
        }
    }
    AppRuntimeSpec {
        port: port_for_slug(slug),
        artifact: format!(
            "components/{slug}-domain/target/wasm32-wasip2/release/{}_domain.wasm",
            slug.replace('-', "_")
        ),
        static_dir: None,
        exists: false,
    }
}

fn load_app_migrations(repo_root: &Path, slug: &str) -> Result<Vec<Value>, String> {
    let dir = repo_root.join("apps").join(slug).join("migrations");
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut entries: Vec<(u32, String, String)> = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| format!("reading {}: {e}", dir.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("sql") {
            continue;
        }
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        let (ver_str, name) = stem.split_once('_').unwrap_or((stem, "migration"));
        let version: u32 = ver_str.parse().map_err(|_| {
            format!(
                "migration file '{}' must start with numeric prefix like 0001_init.sql",
                path.display()
            )
        })?;
        let sql =
            fs::read_to_string(&path).map_err(|e| format!("reading {}: {e}", path.display()))?;
        entries.push((version, name.to_string(), sql));
    }
    entries.sort_by_key(|(v, _, _)| *v);
    Ok(entries
        .into_iter()
        .map(|(version, name, sql)| {
            let sha256 = hex::encode(Sha256::digest(sql.as_bytes()));
            json!({ "version": version, "name": name, "sql": sql, "sha256": sha256 })
        })
        .collect())
}

async fn apply_migrations(
    client: &reqwest::Client,
    slug: &str,
    migrations: &[Value],
    dry_run: bool,
) -> Result<Value, String> {
    let resp = client
        .post(format!("http://127.0.0.1:8096/v1/app/{slug}/migrate"))
        .header("tailscale-user-login", "portal-runner")
        .json(&json!({ "migrations": migrations, "dry_run": dry_run, "allow_destructive": false }))
        .send()
        .await
        .map_err(|e| format!("comp-datalake migrate RPC failed: {e}"))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("comp-datalake migrate ({status}): {body}"));
    }
    serde_json::from_str(&body).map_err(|e| format!("invalid migrate JSON: {e}"))
}

async fn verify_staging_health(
    host_bin: &Path,
    repo_root: &Path,
    slug: &str,
    spec: &AppRuntimeSpec,
) -> Result<(), String> {
    let staging_port = spec.port.saturating_add(10000);
    let staging_addr = format!("127.0.0.1:{staging_port}");
    let mut cmd = Command::new(host_bin);
    cmd.args([
        "--addr",
        &staging_addr,
        "--kv",
        "sqlite",
        "--app-slug",
        slug,
        "--datalake-url",
        "http://127.0.0.1:8096",
        "--allow-private-egress",
        "--egress",
        "127.0.0.1:8096",
        "--component",
        &spec.artifact,
    ]);
    if let Some(ref dir) = spec.static_dir {
        cmd.args(["--static-dir", dir]);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0);
    let mut child = cmd
        .current_dir(repo_root)
        .spawn()
        .map_err(|e| format!("staging holon-host failed to spawn: {e}"))?;

    let client = reqwest::Client::new();
    let health_url = format!("http://{staging_addr}/healthz");
    let mut ok = false;
    for _ in 0..15 {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        if let Ok(resp) = client.get(&health_url).send().await {
            if resp.status().is_success() {
                ok = true;
                break;
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    if ok {
        Ok(())
    } else {
        Err(format!("staging /healthz check failed on {staging_addr}"))
    }
}

async fn run_build_and_deploy(
    state: &AppState,
    slug: &str,
    prompt: &str,
    profile: &str,
    backup_src: Option<String>,
) {
    let target_dir = state.repo_root.join("components").join(format!("{slug}-domain"));
    let lib_rs_path = target_dir.join("src/lib.rs");
    let restore_backup = || {
        if let Some(ref orig) = backup_src {
            let _ = fs::write(&lib_rs_path, orig);
        }
    };

    let spec = read_existing_spec(&state.repo_root, slug);

    // Pre-deploy step: provision isolated versioned PostgreSQL schema (`app_<slug>`) in comp-datalake
    push_job_log(
        state,
        slug,
        "provisioning",
        format!("[datalake] Provisioning versioned schema app_{}...", slug.replace('-', "_")),
    );
    let client = reqwest::Client::new();
    match client
        .post(format!("http://127.0.0.1:8096/v1/app/{slug}/provision"))
        .header("tailscale-user-login", "portal-runner")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => {
            let body = resp.text().await.unwrap_or_default();
            push_job_log(state, slug, "provisioning", format!("[datalake] Ready: {body}"));
        }
        Ok(resp) => {
            restore_backup();
            fail_job(
                state,
                slug,
                "datalake-failed",
                format!("comp-datalake provision returned {}", resp.status()),
            );
            return;
        }
        Err(e) => {
            restore_backup();
            fail_job(state, slug, "datalake-failed", format!("comp-datalake unreachable: {e}"));
            return;
        }
    }
    let is_standalone = fs::read_to_string(target_dir.join("Cargo.toml"))
        .map(|c| c.contains("[workspace]"))
        .unwrap_or(false);

    push_job_log(state, slug, "building", "[build] Compiling wasm32-wasip2...".to_string());
    let run_cargo = || {
        if is_standalone {
            Command::new("cargo")
                .args(["build", "--target", "wasm32-wasip2", "--release"])
                .current_dir(&target_dir)
                .output()
        } else {
            Command::new("cargo")
                .args([
                    "build",
                    "--manifest-path",
                    "components/Cargo.toml",
                    "--target",
                    "wasm32-wasip2",
                    "--release",
                    "-p",
                    &format!("{slug}-domain"),
                ])
                .current_dir(&state.repo_root)
                .output()
        }
    };

    let mut build_out = run_cargo();
    if let Ok(ref out) = build_out {
        if !out.status.success() {
            let err_txt = String::from_utf8_lossy(&out.stderr).to_string();
            push_job_log(
                state,
                slug,
                "building",
                format!("[build] First compile failed, asking agent to fix:\n{err_txt}"),
            );
            // Ensure outgoing-handler is imported if the generated code references it
            let wit_path = target_dir.join("wit/world.wit");
            if err_txt.contains("outgoing_handler") {
                if let Ok(wit) = fs::read_to_string(&wit_path) {
                    if !wit.contains("wasi:http/outgoing-handler") {
                        let patched = wit.replace(
                            "export wasi:http/incoming-handler@0.2.0;",
                            "import wasi:http/outgoing-handler@0.2.0;\n    export wasi:http/incoming-handler@0.2.0;",
                        );
                        let _ = fs::write(&wit_path, patched);
                        push_job_log(
                            state,
                            slug,
                            "building",
                            "[wit] Added wasi:http/outgoing-handler@0.2.0 to wit/world.wit"
                                .to_string(),
                        );
                    }
                }
            }
            let cur = fs::read_to_string(&lib_rs_path).unwrap_or_default();
            let wit_cur = fs::read_to_string(&wit_path).unwrap_or_default();
            let fix_prompt = format!(
                "Fix the Rust compile error below in components/{slug}-domain/src/lib.rs.\nOutput ONLY valid Rust code with NO markdown fences.\n\nwit/world.wit:\n{wit_cur}\n\nCompiler error:\n{err_txt}\n\nCurrent src/lib.rs:\n{cur}"
            );
            if let Ok(fix_out) = Command::new("claude").args(["-p", &fix_prompt]).output() {
                if fix_out.status.success() {
                    let fixed = strip_code_fences(&String::from_utf8_lossy(&fix_out.stdout));
                    if !fixed.is_empty() {
                        let _ = fs::write(&lib_rs_path, fixed);
                        push_job_log(
                            state,
                            slug,
                            "building",
                            "[agent] Applied compiler fix, retrying build...".to_string(),
                        );
                    }
                }
            }
            build_out = run_cargo();
        }
    }

    match build_out {
        Ok(out) if out.status.success() => {
            push_job_log(
                state,
                slug,
                "building",
                "[build] Compiled wasm32-wasip2 artifact".to_string(),
            );
        }
        Ok(out) => {
            restore_backup();
            let stderr = String::from_utf8_lossy(&out.stderr).to_string();
            fail_job(
                state,
                slug,
                "build-failed",
                format!("build failed (restored previous version): {stderr}"),
            );
            return;
        }
        Err(e) => {
            restore_backup();
            fail_job(state, slug, "build-failed", format!("cargo exec failed: {e}"));
            return;
        }
    }

    if spec.artifact.ends_with(".composed.wasm") {
        push_job_log(
            state,
            slug,
            "building",
            format!("[compose] Running cargo xtask compose {slug}..."),
        );
        let compose_out = Command::new("cargo")
            .args(["xtask", "compose", slug])
            .current_dir(&state.repo_root)
            .output();
        match compose_out {
            Ok(out) if out.status.success() => {
                let ui_dir = state.repo_root.join(format!("examples/{slug}/ui"));
                if ui_dir.is_dir() {
                    let _ = Command::new("npm")
                        .args([
                            "--prefix",
                            ui_dir.to_str().unwrap_or(""),
                            "run",
                            "build",
                            "--",
                            &format!("--base=/apps/{slug}/"),
                        ])
                        .current_dir(&state.repo_root)
                        .output();
                }
            }
            Ok(out) => {
                restore_backup();
                fail_job(
                    state,
                    slug,
                    "build-failed",
                    format!(
                        "compose failed (restored previous version): {}",
                        String::from_utf8_lossy(&out.stderr)
                    ),
                );
                return;
            }
            Err(e) => {
                restore_backup();
                fail_job(state, slug, "build-failed", format!("compose exec failed: {e}"));
                return;
            }
        }
    }

    let migrations = match load_app_migrations(&state.repo_root, slug) {
        Ok(m) => m,
        Err(err) => {
            restore_backup();
            fail_job(state, slug, "datalake-failed", err);
            return;
        }
    };
    if !migrations.is_empty() {
        push_job_log(
            state,
            slug,
            "verifying",
            format!("[datalake] Dry-running {} migration(s) on __stage clone + view compatibility check...", migrations.len()),
        );
        if let Err(err) = apply_migrations(&client, slug, &migrations, true).await {
            restore_backup();
            fail_job(state, slug, "verify-failed", err);
            return;
        }
    }

    let host_bin = state.repo_root.join("target/release/holon-host");
    push_job_log(
        state,
        slug,
        "verifying",
        "[verify] Staging health check (/healthz)...".to_string(),
    );
    if let Err(err) = verify_staging_health(&host_bin, &state.repo_root, slug, &spec).await {
        restore_backup();
        fail_job(state, slug, "verify-failed", format!("{err} (kept live version intact)"));
        return;
    }
    push_job_log(state, slug, "deploying", "[verify] Staging /healthz passed".to_string());

    if !migrations.is_empty() {
        match apply_migrations(&client, slug, &migrations, false).await {
            Ok(res) => {
                push_job_log(
                    state,
                    slug,
                    "deploying",
                    format!("[datalake] Applied migrations: {res}"),
                );
            }
            Err(err) => {
                restore_backup();
                fail_job(state, slug, "deploy-failed", err);
                return;
            }
        }
    }

    let tailnet_host =
        std::env::var("TAILNET_HOST").unwrap_or_else(|_| "csatapaci.tail3a9c.ts.net".to_string());
    if !spec.exists {
        let app_toml = format!(
            "name = \"{slug}\"\ndomain = \"{tailnet_host}/apps/{slug}\"\nartifact = \"{}\"\nport = {}\nkv = \"sqlite\"\n\n[config]\nprompt = {:?}\nprofile = {:?}\n",
            spec.artifact, spec.port, prompt, profile
        );
        let app_toml_path = state.repo_root.join("apps").join(format!("{slug}.toml"));
        if let Err(e) = fs::write(&app_toml_path, app_toml) {
            fail_job(state, slug, "deploy-failed", format!("manifest write failed: {e}"));
            return;
        }
        push_job_log(
            state,
            slug,
            "deploying",
            format!("[manifest] Wrote {}", app_toml_path.display()),
        );
    }

    // Stop previous host on that port and wait until the port is actually free
    let addr = format!("127.0.0.1:{}", spec.port);
    if let Ok(out) = Command::new("lsof").args(["-t", "-i", &format!(":{}", spec.port)]).output() {
        for pid in String::from_utf8_lossy(&out.stdout).split_whitespace() {
            let _ = Command::new("kill").args(["-9", pid]).output();
        }
    }
    let _ = Command::new("pkill").args(["-9", "-f", &addr]).output();
    for _ in 0..20 {
        if std::net::TcpStream::connect(&addr).is_err() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }

    let mut cmd = Command::new(&host_bin);
    cmd.args([
        "--addr",
        &addr,
        "--kv",
        "sqlite",
        "--app-slug",
        slug,
        "--datalake-url",
        "http://127.0.0.1:8096",
        "--allow-private-egress",
        "--egress",
        "127.0.0.1:8096",
        "--component",
        &spec.artifact,
    ]);
    if let Some(ref dir) = spec.static_dir {
        cmd.args(["--static-dir", dir]);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0);
    match cmd.current_dir(&state.repo_root).spawn() {
        Ok(child) => {
            let client = reqwest::Client::new();
            let health_url = format!("http://{addr}/healthz");
            let mut live_ok = false;
            for _ in 0..20 {
                tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                if let Ok(resp) = client.get(&health_url).send().await {
                    if resp.status().is_success() {
                        live_ok = true;
                        break;
                    }
                }
            }
            if !live_ok {
                fail_job(
                    state,
                    slug,
                    "deploy-failed",
                    format!("holon-host did not become healthy on {addr}"),
                );
                return;
            }
            push_job_log(
                state,
                slug,
                "deploying",
                format!("[deploy] Started holon-host (pid {}) on {addr}", child.id()),
            );
        }
        Err(e) => {
            fail_job(state, slug, "deploy-failed", format!("holon-host failed: {e}"));
            return;
        }
    }

    let path_prefix = format!("/apps/{slug}");
    match Command::new("tailscale")
        .args(["serve", "--bg", "--set-path", &path_prefix, &spec.port.to_string()])
        .output()
    {
        Ok(out) if out.status.success() => {
            push_job_log(
                state,
                slug,
                "deployed",
                format!("[proxy] Exposed https://{tailnet_host}{path_prefix}"),
            );
        }
        Ok(out) => {
            push_job_log(
                state,
                slug,
                "deployed",
                format!(
                    "[proxy] tailscale serve warning: {}",
                    String::from_utf8_lossy(&out.stderr)
                ),
            );
        }
        Err(e) => {
            push_job_log(state, slug, "deployed", format!("[proxy] tailscale serve error: {e}"));
        }
    }

    finish_job(state, slug, format!("https://{tailnet_host}{path_prefix}"));
}

fn save_prompt_history(repo_root: &Path, slug: &str, kind: &str, prompt: &str) {
    let path = repo_root.join("apps").join(format!("{slug}.prompts.json"));
    let mut list: Vec<Value> = fs::read_to_string(&path)
        .ok()
        .and_then(|r| serde_json::from_str(&r).ok())
        .unwrap_or_default();
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    list.push(json!({ "kind": kind, "prompt": prompt, "ts": ts }));
    let _ = fs::write(&path, serde_json::to_string_pretty(&list).unwrap_or_default());
}

fn ensure_outgoing_handler_wit(repo_root: &Path, slug: &str) {
    let wit_path = repo_root.join("components").join(format!("{slug}-domain/wit/world.wit"));
    if let Ok(wit) = fs::read_to_string(&wit_path) {
        if !wit.contains("wasi:http/outgoing-handler") {
            let patched = wit.replace(
                "export wasi:http/incoming-handler@0.2.0;",
                "import wasi:http/outgoing-handler@0.2.0;\n    export wasi:http/incoming-handler@0.2.0;",
            );
            let _ = fs::write(&wit_path, patched);
        }
    }
}

async fn app_prompts(
    State(state): State<Arc<AppState>>,
    AxumPath(slug): AxumPath<String>,
) -> (StatusCode, Json<Value>) {
    let path = state.repo_root.join("apps").join(format!("{slug}.prompts.json"));
    let prompts: Value = fs::read_to_string(&path)
        .ok()
        .and_then(|r| serde_json::from_str(&r).ok())
        .unwrap_or_else(|| json!([]));
    (StatusCode::OK, Json(json!({ "slug": slug, "prompts": prompts })))
}

async fn create_app(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CreateAppRequest>,
) -> (StatusCode, Json<Value>) {
    let slug = req.slug.trim().to_string();
    let profile = req.profile.unwrap_or_else(|| "unrestricted".to_string());
    if slug.is_empty()
        || !slug.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "slug must match [a-z0-9-]+" })));
    }

    let template_dir = state.repo_root.join("templates/app-starter");
    let target_dir = state.repo_root.join("components").join(format!("{slug}-domain"));
    if target_dir.exists() {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": format!("app '{slug}' already exists") })),
        );
    }

    if let Err(e) = copy_dir(&template_dir, &target_dir) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("scaffold failed: {e}") })),
        );
    }

    let cargo_toml_path = target_dir.join("Cargo.toml");
    if let Ok(cargo_raw) = fs::read_to_string(&cargo_toml_path) {
        let updated =
            cargo_raw.replace("name = \"app-starter\"", &format!("name = \"{slug}-domain\""));
        let _ = fs::write(&cargo_toml_path, updated);
    }

    save_prompt_history(&state.repo_root, &slug, "create", &req.prompt);

    {
        let mut map = state.jobs.lock().unwrap();
        map.insert(
            slug.clone(),
            JobStatus {
                slug: slug.clone(),
                stage: "generating".to_string(),
                log: vec![format!("[scaffold] Creating app '{slug}'...")],
                url: None,
                error: None,
            },
        );
    }

    let state_bg = Arc::clone(&state);
    let slug_bg = slug.clone();
    let prompt_bg = req.prompt.clone();
    tokio::spawn(async move {
        let meta = match reqwest::get("http://127.0.0.1:8096/v1/metadata").await {
            Ok(r) => r.text().await.unwrap_or_else(|_| "{}".to_string()),
            Err(_) => "{}".to_string(),
        };
        let lib_rs_path =
            state_bg.repo_root.join("components").join(format!("{slug_bg}-domain/src/lib.rs"));
        let starter_src = fs::read_to_string(&lib_rs_path).unwrap_or_default();
        let gen_prompt = format!(
            "Generate ONLY valid Rust code (no markdown fences) for components/{slug_bg}-domain/src/lib.rs based on this starter template:\n\n{starter_src}\n\nAvailable datalake metadata:\n{meta}\n\nUser request: {prompt_bg}\nRules:\n1. Keep /healthz returning {{\"status\":\"ok\"}}.\n2. Serve the app's full dark-mode HTML/JS UI on any non-API GET request (including / and /apps/{slug_bg}).\n3. Handle both /api/... and /apps/{slug_bg}/api/... paths.\n4. Persistence: NEVER use in-memory OnceLock/Mutex or localStorage. For this app's own records use `http://127.0.0.1:8096/v1/app/{slug_bg}/records` (GET/POST JSON).\n5. Cross-app reads: if the prompt asks to read data from another app's schema (`app_*.records`), NEVER read another app's `/records` directly; instead propose a read-only SQL view once via `POST http://127.0.0.1:8096/v1/views/propose` (`{{\"name\":\"<view_name>\",\"sql\":\"SELECT id, kind, owner, data, created_at FROM <schema>.records ORDER BY id DESC LIMIT 100\",\"description\":\"...\"}}`) and query it via `POST http://127.0.0.1:8096/v1/query/<view_name>` (body `{{}}`, header `tailscale-user-login`). If query returns 404 (pending approval), show a friendly 'Pending view approval in Portal -> Data Views' message with a Propose/Retry button."
        );
        match Command::new("claude").args(["-p", &gen_prompt]).output() {
            Ok(out) if out.status.success() => {
                let code = strip_code_fences(&String::from_utf8_lossy(&out.stdout));
                if !code.is_empty() {
                    let _ = fs::write(&lib_rs_path, code);
                    push_job_log(
                        &state_bg,
                        &slug_bg,
                        "building",
                        "[agent] Generated src/lib.rs via claude -p".to_string(),
                    );
                }
            }
            Ok(out) => {
                push_job_log(
                    &state_bg,
                    &slug_bg,
                    "building",
                    format!(
                        "[agent] claude -p exited non-zero: {}",
                        String::from_utf8_lossy(&out.stderr)
                    ),
                );
            }
            Err(e) => {
                push_job_log(
                    &state_bg,
                    &slug_bg,
                    "building",
                    format!("[agent] claude -p unavailable ({e}), using starter template"),
                );
            }
        }
        run_build_and_deploy(&state_bg, &slug_bg, &prompt_bg, &profile, None).await;
    });

    (
        StatusCode::ACCEPTED,
        Json(json!({
            "slug": slug,
            "stage": "generating",
            "status_url": format!("/api/apps/{slug}/status")
        })),
    )
}

async fn edit_app(
    State(state): State<Arc<AppState>>,
    AxumPath(slug): AxumPath<String>,
    Json(req): Json<EditAppRequest>,
) -> (StatusCode, Json<Value>) {
    let target_dir = state.repo_root.join("components").join(format!("{slug}-domain"));
    if !target_dir.exists() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("app '{slug}' not found") })),
        );
    }

    save_prompt_history(&state.repo_root, &slug, "create", &req.prompt);

    save_prompt_history(&state.repo_root, &slug, "edit", &req.prompt);
    ensure_outgoing_handler_wit(&state.repo_root, &slug);

    {
        let mut map = state.jobs.lock().unwrap();
        map.insert(
            slug.clone(),
            JobStatus {
                slug: slug.clone(),
                stage: "generating".to_string(),
                log: vec![format!("[edit] Updating '{slug}' with prompt: {}", req.prompt)],
                url: None,
                error: None,
            },
        );
    }

    let state_bg = Arc::clone(&state);
    let slug_bg = slug.clone();
    let prompt_bg = req.prompt.clone();
    tokio::spawn(async move {
        let lib_rs_path =
            state_bg.repo_root.join("components").join(format!("{slug_bg}-domain/src/lib.rs"));
        let current_src = fs::read_to_string(&lib_rs_path).unwrap_or_default();
        let edit_prompt = format!(
            "Modify this existing Rust Wasm component (components/{slug_bg}-domain/src/lib.rs) according to the user's request.\nOutput ONLY valid Rust code with NO markdown fences.\nPersistence: wit/world.wit imports `wasi:http/outgoing-handler@0.2.0`. NEVER store records only in memory (`thread_local!`/`OnceLock`). Use `comp-datalake` at `http://127.0.0.1:8096/v1/app/{slug_bg}/records` (GET returns {{\"records\":[...]}}, POST JSON inserts a persistent PostgreSQL record).\n\nCurrent code:\n{current_src}\n\nRequested change: {prompt_bg}"
        );
        match Command::new("claude").args(["-p", &edit_prompt]).output() {
            Ok(out) if out.status.success() => {
                let code = strip_code_fences(&String::from_utf8_lossy(&out.stdout));
                if !code.is_empty() {
                    let _ = fs::write(&lib_rs_path, code);
                    push_job_log(
                        &state_bg,
                        &slug_bg,
                        "building",
                        "[agent] Updated src/lib.rs via claude -p".to_string(),
                    );
                }
            }
            Ok(out) => {
                fail_job(
                    &state_bg,
                    &slug_bg,
                    "edit-failed",
                    String::from_utf8_lossy(&out.stderr).to_string(),
                );
                return;
            }
            Err(e) => {
                fail_job(&state_bg, &slug_bg, "edit-failed", format!("claude -p failed: {e}"));
                return;
            }
        }
        run_build_and_deploy(&state_bg, &slug_bg, &prompt_bg, "unrestricted", Some(current_src))
            .await;
    });

    (StatusCode::ACCEPTED, Json(json!({ "slug": slug, "stage": "generating" })))
}

async fn app_status(
    State(state): State<Arc<AppState>>,
    AxumPath(slug): AxumPath<String>,
) -> (StatusCode, Json<Value>) {
    let map = state.jobs.lock().unwrap();
    match map.get(&slug) {
        Some(job) => (StatusCode::OK, Json(serde_json::to_value(job).unwrap())),
        None => (StatusCode::NOT_FOUND, Json(json!({ "error": "no active job" }))),
    }
}

async fn proxy_datalake_get(path: &str) -> (StatusCode, Json<Value>) {
    let url = format!("http://127.0.0.1:8096{path}");
    match reqwest::get(&url).await {
        Ok(resp) => {
            let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
            let val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
            (status, Json(val))
        }
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))),
    }
}

async fn list_views() -> (StatusCode, Json<Value>) {
    proxy_datalake_get("/v1/views").await
}

async fn list_audit() -> (StatusCode, Json<Value>) {
    proxy_datalake_get("/v1/audit").await
}

async fn approve_view(AxumPath(name): AxumPath<String>) -> (StatusCode, Json<Value>) {
    let client = reqwest::Client::new();
    match client
        .post(format!("http://127.0.0.1:8096/v1/views/{name}/approve"))
        .header("tailscale-user-login", "admin@holon")
        .send()
        .await
    {
        Ok(resp) => {
            let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
            let val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
            (status, Json(val))
        }
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))),
    }
}

async fn list_agents(State(state): State<Arc<AppState>>) -> Json<Value> {
    let agents_file = state.repo_root.join("apps/agents.json");
    let raw = fs::read_to_string(&agents_file).unwrap_or_else(|_| "[]".to_string());
    let agents: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!([]));
    Json(json!({ "agents": agents }))
}

async fn create_agent(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CreateAgentRequest>,
) -> (StatusCode, Json<Value>) {
    let agents_file = state.repo_root.join("apps/agents.json");
    let mut list: Vec<Value> = fs::read_to_string(&agents_file)
        .ok()
        .and_then(|r| serde_json::from_str(&r).ok())
        .unwrap_or_default();
    let entry = json!({
        "slug": req.slug,
        "schedule": req.schedule,
        "role": req.role,
        "prompt": req.prompt,
        "status": "scheduled"
    });
    list.push(entry.clone());
    let _ = fs::write(&agents_file, serde_json::to_string_pretty(&list).unwrap_or_default());
    (StatusCode::CREATED, Json(entry))
}

fn write_and_reload_caddy(repo_root: &Path) -> Result<(), String> {
    let mut caddy =
        String::from("http://csatapaci.tail3a9c.ts.net {\n    reverse_proxy 127.0.0.1:3095\n}\n\n");
    let apps_dir = repo_root.join("apps");
    if let Ok(entries) = fs::read_dir(&apps_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("toml") {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&path) else {
                continue;
            };
            let Ok(val) = toml::from_str::<toml::Value>(&raw) else {
                continue;
            };
            let Some(name) = val.get("name").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(port) = val.get("port").and_then(|v| v.as_integer()) else {
                continue;
            };
            if name == "portal" || port <= 0 {
                continue;
            }
            caddy.push_str(&format!(
                "http://{name}.csatapaci.tail3a9c.ts.net {{\n    reverse_proxy 127.0.0.1:{port}\n}}\n\n"
            ));
        }
    }
    let caddyfile = Path::new("/tmp/holon-Caddyfile");
    fs::write(caddyfile, caddy).map_err(|e| e.to_string())?;
    let _ = Command::new("caddy")
        .args(["reload", "--config", "/tmp/holon-Caddyfile", "--adapter", "caddyfile"])
        .output();
    Ok(())
}

fn copy_dir(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let path = entry.path();
        let target = dst.join(entry.file_name());
        if path.is_dir() {
            copy_dir(&path, &target)?;
        } else {
            fs::copy(&path, &target)?;
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let repo_root = std::env::current_dir()?;
    let _ = write_and_reload_caddy(&repo_root);
    let state = Arc::new(AppState { repo_root, jobs: Arc::new(Mutex::new(HashMap::new())) });

    let app = Router::new()
        .route("/api/apps", get(list_apps).post(create_app))
        .route("/api/apps/{slug}/edit", post(edit_app))
        .route("/api/apps/{slug}/prompts", get(app_prompts))
        .route("/api/apps/{slug}/status", get(app_status))
        .route("/api/views", get(list_views))
        .route("/api/views/{name}/approve", post(approve_view))
        .route("/api/audit", get(list_audit))
        .route("/api/agents", get(list_agents).post(create_agent))
        .with_state(state);

    let addr: SocketAddr = "127.0.0.1:8095".parse()?;
    let listener = TcpListener::bind(addr).await?;
    println!("portal-runner listening on http://{addr}");
    axum::serve(listener, app).await?;
    Ok(())
}
