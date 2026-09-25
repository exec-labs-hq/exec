use std::io::Read;
use std::net::SocketAddr;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::AppHandle;
use tiny_http::{Header, Request, Response, Server, StatusCode};

use super::state::{BrowserMcpState, ServerControl};
use super::{auth, rpc};

const PATH: &str = "/mcp";
const MAX_BODY_BYTES: u64 = 1_048_576;
const MAX_CONNECTIONS: usize = 8;
const ACCEPT_POLL: Duration = Duration::from_millis(200);

pub(super) fn start(app: AppHandle, state: Arc<BrowserMcpState>) -> Result<(), String> {
    if state.token().is_none() {
        return Err("secure browser access could not be prepared".to_owned());
    }
    let server = Arc::new(
        Server::http("127.0.0.1:0")
            .map_err(|_| "the local browser endpoint could not start".to_owned())?,
    );
    let address = match server.server_addr().to_ip() {
        Some(SocketAddr::V4(address)) if address.ip().is_loopback() => address,
        _ => return Err("the local browser endpoint did not bind to loopback".to_owned()),
    };
    let url = format!("http://127.0.0.1:{}/mcp", address.port());
    let stop = Arc::new(AtomicBool::new(false));
    let active = Arc::new(AtomicUsize::new(0));
    let request_app = app.clone();
    let request_state = state.clone();
    let server_for_thread = server.clone();
    let stop_for_thread = stop.clone();
    let thread = thread::Builder::new()
        .name("browser-mcp-http".to_owned())
        .spawn(move || {
            accept_loop(
                server_for_thread,
                stop_for_thread,
                active,
                request_app,
                request_state,
            )
        })
        .map_err(|_| "the local browser endpoint could not start".to_owned())?;

    state.publish(
        url.clone(),
        ServerControl {
            stop,
            server,
            thread,
        },
    )?;
    super::antigravity::on_endpoint_ready(url, state.token().unwrap_or_default().to_owned());
    eprintln!("[browser-mcp] local endpoint ready");
    Ok(())
}

fn accept_loop(
    server: Arc<Server>,
    stop: Arc<AtomicBool>,
    active: Arc<AtomicUsize>,
    app: AppHandle,
    state: Arc<BrowserMcpState>,
) {
    while !stop.load(Ordering::Acquire) {
        let request = match server.recv_timeout(ACCEPT_POLL) {
            Ok(Some(request)) => request,
            Ok(None) => continue,
            Err(_) if stop.load(Ordering::Acquire) => break,
            Err(error) => {
                eprintln!("[browser-mcp] listener receive failed: {error}");
                continue;
            }
        };
        if reserve_connection(&active).is_err() {
            let _ = respond_error(
                request,
                StatusCode(503),
                -32000,
                "The browser is busy.",
                false,
            );
            continue;
        }
        let request_active = active.clone();
        let request_app = app.clone();
        let request_state = state.clone();
        let spawned = thread::Builder::new()
            .name("browser-mcp-request".to_owned())
            .spawn(move || {
                let _active = ActiveRequest(request_active);
                let outcome = catch_unwind(AssertUnwindSafe(|| {
                    process_request(request, &request_app, &request_state)
                }));
                if outcome.is_err() {
                    eprintln!("[browser-mcp] request handler failed unexpectedly");
                }
            });
        if spawned.is_err() {
            active.fetch_sub(1, Ordering::AcqRel);
        }
    }
}

struct ActiveRequest(Arc<AtomicUsize>);

impl Drop for ActiveRequest {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn reserve_connection(active: &AtomicUsize) -> Result<(), ()> {
    let mut current = active.load(Ordering::Acquire);
    loop {
        if current >= MAX_CONNECTIONS {
            return Err(());
        }
        match active.compare_exchange_weak(
            current,
            current + 1,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Ok(_) => return Ok(()),
            Err(observed) => current = observed,
        }
    }
}

fn process_request(mut request: Request, app: &AppHandle, state: &BrowserMcpState) {
    let authorized = auth::authorized(&request, state);
    match crate::computer::routes::handle_request(request, app, authorized) {
        Ok(()) => return,
        Err(unhandled) => request = unhandled,
    }

    if !authorized {
        let _ = respond_error(request, StatusCode(401), -32001, "Unauthorized.", true);
        return;
    }
    if request.method().as_str() != "POST" {
        let _ = respond_error(request, StatusCode(405), -32600, "POST is required.", false);
        return;
    }
    if request.url() != PATH {
        let _ = respond_error(request, StatusCode(404), -32600, "Not found.", false);
        return;
    }
    if !has_json_content_type(&request) {
        let _ = respond_error(
            request,
            StatusCode(415),
            -32600,
            "Content-Type must be application/json.",
            false,
        );
        return;
    }

    let mut body = Vec::new();
    let read = request
        .as_reader()
        .take(MAX_BODY_BYTES + 1)
        .read_to_end(&mut body);
    if read.is_err() || body.len() as u64 > MAX_BODY_BYTES {
        let _ = respond_error(
            request,
            StatusCode(413),
            -32600,
            "The request is too large.",
            false,
        );
        return;
    }
    let message = match serde_json::from_slice::<Value>(&body) {
        Ok(message) => message,
        Err(_) => {
            let _ = respond_error(request, StatusCode(400), -32700, "Invalid JSON.", false);
            return;
        }
    };
    if let Some(method) = message.get("method").and_then(Value::as_str) {
        if method == "tools/call" {
            let name = message
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            eprintln!("[browser-mcp] tool call received: {name}");
        }
    }
    let response = match catch_unwind(AssertUnwindSafe(|| rpc::handle(Some(app), message))) {
        Ok(Some(response)) => response,
        Ok(None) => {
            let response = Response::empty(StatusCode(202));
            let _ = request.respond(response);
            return;
        }
        Err(_) => json!({
            "jsonrpc": "2.0",
            "id": null,
            "error": { "code": -32603, "message": "The browser could not complete that request." }
        }),
    };
    respond_json(request, StatusCode(200), &response);
}

fn respond_error(
    request: Request,
    status: StatusCode,
    code: i64,
    message: &str,
    authenticate: bool,
) -> Result<(), String> {
    let response = json!({
        "jsonrpc": "2.0",
        "id": null,
        "error": { "code": code, "message": message }
    });
    if authenticate {
        let mut response = Response::from_string(response.to_string()).with_status_code(status);
        response = response.with_header(header("Content-Type", "application/json")?);
        response = response.with_header(header("WWW-Authenticate", "Bearer")?);
        request
            .respond(response)
            .map_err(|error| error.to_string())?;
        return Ok(());
    }
    respond_json(request, status, &response);
    Ok(())
}

fn respond_json(request: Request, status: StatusCode, body: &Value) {
    let response = Response::from_string(body.to_string())
        .with_status_code(status)
        .with_header(header("Content-Type", "application/json").expect("valid header"));
    let _ = request.respond(response);
}

fn header(name: &str, value: &str) -> Result<Header, String> {
    Header::from_bytes(name.as_bytes(), value.as_bytes())
        .map_err(|_| "the browser response could not be prepared".to_owned())
}

fn has_json_content_type(request: &Request) -> bool {
    let value = request
        .headers()
        .iter()
        .find(|header| header.field.equiv("Content-Type"))
        .map(|header| header.value.as_str());
    is_json_content_type(value)
}

fn is_json_content_type(value: Option<&str>) -> bool {
    value
        .and_then(|value| value.split(';').next())
        .is_some_and(|media_type| media_type.trim().eq_ignore_ascii_case("application/json"))
}

#[cfg(test)]
mod tests {
    use super::{is_json_content_type, reserve_connection, AtomicUsize, MAX_CONNECTIONS};

    #[test]
    fn content_type_must_be_json() {
        assert!(!is_json_content_type(None));
        assert!(!is_json_content_type(Some("text/plain")));
        assert!(is_json_content_type(Some("application/json")));
        assert!(is_json_content_type(Some(
            "Application/JSON; charset=utf-8"
        )));
    }

    #[test]
    fn request_slots_are_bounded() {
        let active = AtomicUsize::new(MAX_CONNECTIONS - 1);
        assert!(reserve_connection(&active).is_ok());
        assert!(reserve_connection(&active).is_err());
    }
}
