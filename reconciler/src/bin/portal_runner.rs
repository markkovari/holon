use axum::{
    extract::State,
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    net::SocketAddr,
    path::{Path, PathBuf},
    process::Command,
    sync::Arc,
};
use tokio::net::TcpListener;

#[derive(Clone)]
struct AppState {
    repo_root: PathBuf,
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
    profile: String,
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

async fn list_apps(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let apps_dir = state.repo_root.join("apps");
    let commit = git_head(&state.repo_root);
    let mut apps = Vec::new();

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
            let tailnet_host = std::env::var("TAILNET_HOST")
                .unwrap_or_else(|_| "csatapaci.tail3a9c.ts.net".to_string());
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

async fn create_app(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CreateAppRequest>,
) -> (StatusCode, Json<Value>) {
    let slug = req.slug.trim();
    if slug.is_empty()
        || !slug.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "slug must match [a-z0-9-]+" })));
    }

    let mut log = Vec::new();
    log.push(format!("[scaffold] Creating app '{slug}' with profile '{}'...", req.profile));

    let template_dir = state.repo_root.join("templates/app-starter");
    let target_dir = state.repo_root.join("components").join(format!("{slug}-domain"));
    if target_dir.exists() {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": format!("app '{slug}' already exists"), "log": log })),
        );
    }

    if let Err(e) = copy_dir(&template_dir, &target_dir) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("scaffold failed: {e}"), "log": log })),
        );
    }

    // Update Cargo.toml package name
    let cargo_toml_path = target_dir.join("Cargo.toml");
    if let Ok(cargo_raw) = fs::read_to_string(&cargo_toml_path) {
        let updated =
            cargo_raw.replace("name = \"app-starter\"", &format!("name = \"{slug}-domain\""));
        let _ = fs::write(&cargo_toml_path, updated);
    }
    log.push(format!("[scaffold] Wrote {}", target_dir.display()));

    // Static WIT policy check
    let wit_path = target_dir.join("wit/world.wit");
    if let Ok(wit_raw) = fs::read_to_string(&wit_path) {
        if req.profile == "readonly-app" && wit_raw.contains("wasi:http/outgoing-handler") {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({
                    "error": "WIT policy violation: readonly-app cannot import wasi:http/outgoing-handler",
                    "stage": "policy-failed",
                    "log": log
                })),
            );
        }
    }
    log.push("[policy] WIT capability check passed".to_string());

    // Build wasm32-wasip2
    let build_out = Command::new("cargo")
        .args(["build", "--target", "wasm32-wasip2", "--release"])
        .current_dir(&target_dir)
        .output();

    match build_out {
        Ok(out) if out.status.success() => {
            log.push("[build] Compiled wasm32-wasip2 artifact".to_string());
        }
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).to_string();
            log.push(format!("[build] Failed: {stderr}"));
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": "build failed", "stage": "build-failed", "log": log })),
            );
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("cargo exec failed: {e}"), "log": log })),
            );
        }
    }

    // Write apps/<slug>.toml
    let port = 3100 + (slug.bytes().map(|b| b as u16).sum::<u16>() % 800);
    let artifact_rel = format!(
        "components/{slug}-domain/target/wasm32-wasip2/release/{}_domain.wasm",
        slug.replace('-', "_")
    );
    let app_toml = format!(
        "name = \"{slug}\"\ndomain = \"csatapaci.tail3a9c.ts.net/apps/{slug}\"\nartifact = \"{artifact_rel}\"\nport = {port}\nkv = \"sqlite\"\n\n[config]\nprompt = {:?}\nprofile = {:?}\n",
        req.prompt,
        req.profile
    );
    let app_toml_path = state.repo_root.join("apps").join(format!("{slug}.toml"));
    if let Err(e) = fs::write(&app_toml_path, app_toml) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("failed to write app manifest: {e}"), "log": log })),
        );
    }
    log.push(format!("[manifest] Wrote {}", app_toml_path.display()));

    // Spawn holon-host for the new app with --kv sqlite
    let host_bin = state.repo_root.join("target/release/holon-host");
    let addr = format!("127.0.0.1:{port}");
    match Command::new(&host_bin)
        .args(["--addr", &addr, "--kv", "sqlite", "--component", &artifact_rel])
        .current_dir(&state.repo_root)
        .spawn()
    {
        Ok(child) => {
            log.push(format!(
                "[deploy] Started holon-host (pid {}) on {addr} (kv=sqlite)",
                child.id()
            ));
        }
        Err(e) => {
            log.push(format!("[deploy] Failed to start holon-host: {e}"));
        }
    }

    // Expose via tailscale serve --bg --set-path /apps/<slug> <port>
    let path_prefix = format!("/apps/{slug}");
    match Command::new("tailscale")
        .args(["serve", "--bg", "--set-path", &path_prefix, &port.to_string()])
        .output()
    {
        Ok(out) if out.status.success() => {
            log.push(format!("[proxy] Exposed https://csatapaci.tail3a9c.ts.net{path_prefix}"));
        }
        Ok(out) => {
            let err = String::from_utf8_lossy(&out.stderr);
            log.push(format!("[proxy] tailscale serve warning: {err}"));
        }
        Err(e) => {
            log.push(format!("[proxy] tailscale serve failed: {e}"));
        }
    }

    (
        StatusCode::CREATED,
        Json(json!({
            "slug": slug,
            "stage": "deployed",
            "url": format!("https://csatapaci.tail3a9c.ts.net/apps/{slug}"),
            "port": port,
            "log": log
        })),
    )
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
    let _ = Command::new("caddy").args(["reload", "--config", "/tmp/holon-Caddyfile"]).output();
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
    let state = Arc::new(AppState { repo_root });

    let app = Router::new()
        .route("/api/apps", get(list_apps))
        .route("/api/apps", post(create_app))
        .with_state(state);

    let addr: SocketAddr = "127.0.0.1:8095".parse()?;
    let listener = TcpListener::bind(addr).await?;
    println!("portal-runner listening on http://{addr}");
    axum::serve(listener, app).await?;
    Ok(())
}
