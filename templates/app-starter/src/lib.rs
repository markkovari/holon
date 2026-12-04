#[allow(warnings)]
mod bindings {
    wit_bindgen::generate!({
        path: [
            "../../wit/deps/wasi-io-0.2.0",
            "../../wit/deps/wasi-cli-0.2.0",
            "../../wit/deps/wasi-random-0.2.0",
            "../../wit/deps/wasi-clocks-0.2.0",
            "../../wit/deps/wasi-http-0.2.0",
            "../../wit/deps/wasi-config-0.2.0-rc.1",
            "wit",
        ],
        world: "starter:app/starter-app",
        generate_all,
    });
}

use bindings::exports::wasi::http::incoming_handler::Guest;
use bindings::wasi::http::outgoing_handler;
use bindings::wasi::http::types::{
    Fields, IncomingBody, IncomingRequest, Method, OutgoingBody, OutgoingRequest, OutgoingResponse,
    ResponseOutparam, Scheme,
};

struct Component;

fn read_body(body: IncomingBody) -> Vec<u8> {
    let Ok(stream) = body.stream() else { return Vec::new() };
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

fn send(outparam: ResponseOutparam, status: u16, content_type: &str, body: &[u8]) {
    let headers = Fields::new();
    let _ = headers.set(&"content-type".to_string(), &[content_type.as_bytes().to_vec()]);
    let resp = OutgoingResponse::new(headers);
    let _ = resp.set_status_code(status);
    let out_body = resp.body().expect("body");
    ResponseOutparam::set(outparam, Ok(resp));
    if !body.is_empty() {
        let stream = out_body.write().expect("stream");
        for chunk in body.chunks(4096) {
            let _ = stream.blocking_write_and_flush(chunk);
        }
        drop(stream);
    }
    let _ = OutgoingBody::finish(out_body, None);
}

#[allow(dead_code)]
fn datalake_request(method: Method, path: &str, caller: &str, body_bytes: &[u8]) -> (u16, Vec<u8>) {
    let headers = Fields::new();
    let _ = headers.set(&"content-type".to_string(), &[b"application/json".to_vec()]);
    let _ = headers.set(&"tailscale-user-login".to_string(), &[caller.as_bytes().to_vec()]);
    let req = OutgoingRequest::new(headers);
    let _ = req.set_method(&method);
    let _ = req.set_scheme(Some(&Scheme::Http));
    let _ = req.set_authority(Some("127.0.0.1:8096"));
    let _ = req.set_path_with_query(Some(path));
    if !body_bytes.is_empty() {
        if let Ok(b) = req.body() {
            if let Ok(s) = b.write() {
                for chunk in body_bytes.chunks(4096) {
                    let _ = s.blocking_write_and_flush(chunk);
                }
                drop(s);
            }
            let _ = OutgoingBody::finish(b, None);
        }
    }
    let Ok(fut) = outgoing_handler::handle(req, None) else { return (502, b"{\"error\":\"datalake handle\"}".to_vec()); };
    fut.subscribe().block();
    let Some(Ok(Ok(resp))) = fut.get() else { return (502, b"{\"error\":\"datalake resp\"}".to_vec()); };
    let status = resp.status();
    let bytes = resp.consume().map(read_body).unwrap_or_default();
    (status, bytes)
}

impl Guest for Component {
    fn handle(request: IncomingRequest, response_out: ResponseOutparam) {
        let path = request.path_with_query().unwrap_or_else(|| "/".to_string());
        let path = path.split('?').next().unwrap_or("/");
        if path == "/healthz" {
            send(response_out, 200, "application/json", br#"{"status":"ok"}"#);
            return;
        }
        send(
            response_out,
            200,
            "text/html; charset=utf-8",
            b"<!doctype html><html><body><h1>Holon Starter App</h1></body></html>",
        );
    }
}

bindings::export!(Component with_types_in bindings);
