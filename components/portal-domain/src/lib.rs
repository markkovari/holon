//! `portal-domain` — Holon Self-Service App Portal.
//!
//! Serves the embedded SPA (`ui:assets/files`), resolves caller identity from
//! Tailscale headers or Google OAuth/OIDC session, and proxies workload registry
//! + agent deployment requests to the local `portal-runner` / `holon-agentd`
//! loopback endpoint.

#[allow(warnings)]
mod bindings {
    wit_bindgen::generate!({
        path: [
            "../../wit/ui-assets",
            "../../wit/deps/wasi-io-0.2.0",
            "../../wit/deps/wasi-cli-0.2.0",
            "../../wit/deps/wasi-random-0.2.0",
            "../../wit/deps/wasi-clocks-0.2.0",
            "../../wit/deps/wasi-http-0.2.0",
            "../../wit/deps/wasi-config-0.2.0-rc.1",
            "wit",
        ],
        world: "portal:app/portal-app",
        generate_all,
    });
}

use bindings::exports::wasi::http::incoming_handler::Guest;
use bindings::ui::assets::files as statics;
use bindings::wasi::config::store as config;
use bindings::wasi::http::outgoing_handler;
use bindings::wasi::http::types::{
    Fields, IncomingBody, IncomingRequest, Method, OutgoingBody, OutgoingRequest, OutgoingResponse,
    ResponseOutparam, Scheme,
};
use serde_json::{json, Value};

struct Component;

fn cfg(key: &str, default: &str) -> String {
    config::get(key).ok().flatten().unwrap_or_else(|| default.to_string())
}

fn read_body(body: IncomingBody) -> Vec<u8> {
    let Ok(stream) = body.stream() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    loop {
        match stream.blocking_read(8192) {
            Ok(chunk) if chunk.is_empty() => break,
            Ok(chunk) => out.extend_from_slice(&chunk),
            Err(_) => break,
        }
    }
    drop(stream);
    let _ = IncomingBody::finish(body);
    out
}

fn send_response(outparam: ResponseOutparam, status: u16, content_type: &str, body: &[u8]) {
    let headers = Fields::new();
    let _ = headers.set(&"content-type".to_string(), &[content_type.as_bytes().to_vec()]);
    let resp = OutgoingResponse::new(headers);
    let _ = resp.set_status_code(status);
    let out_body = resp.body().expect("response body");
    ResponseOutparam::set(outparam, Ok(resp));
    if !body.is_empty() {
        let stream = out_body.write().expect("write stream");
        for chunk in body.chunks(4096) {
            let _ = stream.blocking_write_and_flush(chunk);
        }
        drop(stream);
    }
    let _ = OutgoingBody::finish(out_body, None);
}

fn send_json(outparam: ResponseOutparam, status: u16, val: &Value) {
    let bytes = serde_json::to_vec(val).unwrap_or_else(|_| b"{}".to_vec());
    send_response(outparam, status, "application/json", &bytes);
}

fn header_str(headers: &[(String, Vec<u8>)], name: &str) -> Option<String> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .and_then(|(_, v)| String::from_utf8(v.clone()).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn resolve_identity(headers: &[(String, Vec<u8>)]) -> Option<Value> {
    if let Some(login) = header_str(headers, "tailscale-user-login") {
        let name = header_str(headers, "tailscale-user-name").unwrap_or_else(|| login.clone());
        let tags: Vec<String> = header_str(headers, "tailscale-tags")
            .map(|t| t.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect())
            .unwrap_or_default();
        return Some(json!({
            "subject": login,
            "display_name": name,
            "provider": "tailscale",
            "tags": tags,
        }));
    }
    if let Some(oauth_user) = header_str(headers, "x-oauth-user") {
        return Some(json!({
            "subject": oauth_user,
            "display_name": oauth_user,
            "provider": "google-oauth",
            "tags": ["tag:oauth"],
        }));
    }
    if cfg("auth-optional", "on") == "on" {
        return Some(json!({
            "subject": "local-dev@holon.internal",
            "display_name": "Local Dev",
            "provider": "local",
            "tags": ["tag:eng"],
        }));
    }
    None
}

fn proxy_runner(method: Method, path: &str, req_body: &[u8]) -> Result<(u16, Vec<u8>), String> {
    let base = cfg("portal-runner-url", "http://127.0.0.1:8095");
    let authority = base
        .strip_prefix("http://")
        .or_else(|| base.strip_prefix("https://"))
        .unwrap_or(&base)
        .to_string();
    let scheme = if base.starts_with("https://") {
        Scheme::Https
    } else {
        Scheme::Http
    };

    let headers = Fields::new();
    let _ = headers.set(&"content-type".to_string(), &[b"application/json".to_vec()]);
    let out_req = OutgoingRequest::new(headers);
    let _ = out_req.set_method(&method);
    let _ = out_req.set_scheme(Some(&scheme));
    let _ = out_req.set_authority(Some(&authority));
    let _ = out_req.set_path_with_query(Some(path));

    if !req_body.is_empty() {
        let body = out_req.body().map_err(|_| "outgoing body".to_string())?;
        let stream = body.write().map_err(|_| "write stream".to_string())?;
        for chunk in req_body.chunks(4096) {
            let _ = stream.blocking_write_and_flush(chunk);
        }
        drop(stream);
        let _ = OutgoingBody::finish(body, None);
    }

    let future = outgoing_handler::handle(out_req, None).map_err(|e| format!("{e:?}"))?;
    let pollable = future.subscribe();
    pollable.block();
    let res = future
        .get()
        .ok_or_else(|| "missing response".to_string())?
        .map_err(|_| "response failed".to_string())?
        .map_err(|e| format!("{e:?}"))?;

    let status = res.status();
    let in_body = res.consume().map_err(|_| "consume body".to_string())?;
    let bytes = read_body(in_body);
    Ok((status, bytes))
}

impl Guest for Component {
    fn handle(request: IncomingRequest, response_out: ResponseOutparam) {
        let method = request.method();
        let path_with_query = request.path_with_query().unwrap_or_else(|| "/".to_string());
        let path = path_with_query.split('?').next().unwrap_or("/");
        let headers = request.headers().entries();
        let body_bytes = request.consume().map(read_body).unwrap_or_default();

        if path == "/healthz" {
            send_json(response_out, 200, &json!({"status": "ok", "service": "portal"}));
            return;
        }

        if path == "/api/me" {
            match resolve_identity(&headers) {
                Some(me) => send_json(response_out, 200, &me),
                None => send_json(response_out, 401, &json!({"error": "unauthorized"})),
            }
            return;
        }

        if path == "/api/apps"
            || path.starts_with("/api/apps/")
            || path == "/api/views"
            || path.starts_with("/api/views/")
            || path == "/api/audit"
            || path == "/api/agents"
        {
            match method {
                Method::Get => match proxy_runner(Method::Get, path, &[]) {
                    Ok((status, bytes)) => send_response(response_out, status, "application/json", &bytes),
                    Err(err) => send_json(
                        response_out,
                        502,
                        &json!({"error": err}),
                    ),
                },
                Method::Post => match proxy_runner(Method::Post, path, &body_bytes) {
                    Ok((status, bytes)) => send_response(response_out, status, "application/json", &bytes),
                    Err(err) => send_json(response_out, 502, &json!({"error": err})),
                },
                _ => send_json(response_out, 405, &json!({"error": "method not allowed"})),
            }
            return;
        }

        let asset_path = if path == "/" { "/index.html" } else { path };
        if let Some(asset) = statics::get(asset_path) {
            send_response(response_out, 200, &asset.content_type, &asset.body);
            return;
        }

        send_json(response_out, 404, &json!({"error": "not found", "path": path}));
    }
}

bindings::export!(Component with_types_in bindings);
