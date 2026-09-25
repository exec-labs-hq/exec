//! HTTP routes for live display streaming and agent action telemetry.

use std::io::Read;
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tiny_http::{Header, Request, Response, StatusCode};

use super::capture;
use super::state::ComputerState;
use super::{lifecycle, window};

const MAX_BODY_BYTES: u64 = 1_048_576;

/// Handle incoming HTTP request if it matches `/computer/*`.
/// Returns `Ok(())` if handled, or `Err(request)` if not matched.
///
/// Routes that launch apps or drive input require the endpoint's bearer, so a
/// web page that reaches this loopback port cannot trigger them.
#[allow(clippy::result_large_err)]
pub fn handle_request(request: Request, app: &AppHandle, authorized: bool) -> Result<(), Request> {
    let url = request.url().to_owned();
    let path = url.split('?').next().unwrap_or(&url);

    match (request.method().as_str(), path) {
        ("GET" | "HEAD", "/computer/stream" | "/computer/frame") => {
            handle_stream(request, app);
            Ok(())
        }
        ("GET" | "HEAD", "/computer/status") => {
            handle_status(request, app);
            Ok(())
        }
        ("POST", "/computer/action" | "/computer/open") if !authorized => {
            respond_json(request, 401, &serde_json::json!({ "status": "unauthorized", "error": "Unauthorized." }));
            Ok(())
        }
        ("POST", "/computer/action") => {
            handle_action(request, app);
            Ok(())
        }
        ("POST", "/computer/open") => {
            handle_open(request, app);
            Ok(())
        }
        _ => Err(request),
    }
}

/// Serve a frame only while a session is open. Outside one the geometry falls
/// back to the person's main display, which must never be captured.
fn handle_stream(request: Request, app: &AppHandle) {
    let geom = app
        .try_state::<ComputerState>()
        .filter(|state| state.is_active())
        .map(|state| state.display_geometry());
    if let Some(jpeg) = geom.and_then(|geom| capture::capture_desktop_jpeg(Some(geom))) {
        let mut response = Response::from_data(jpeg).with_status_code(StatusCode(200));
        if let Ok(content_type) = Header::from_bytes(&b"Content-Type"[..], &b"image/jpeg"[..]) {
            response.add_header(content_type);
        }
        if let Ok(cache_control) = Header::from_bytes(&b"Cache-Control"[..], &b"no-store, no-cache, must-revalidate"[..]) {
            response.add_header(cache_control);
        }
        let _ = request.respond(response);
    } else {
        let response = Response::empty(StatusCode(404));
        let _ = request.respond(response);
    }
}

fn handle_status(request: Request, app: &AppHandle) {
    let (taken_over, target_app, controller, geom) = match app.try_state::<ComputerState>() {
        Some(state) => (
            state.is_taken_over(),
            state.target_app(),
            state.controller(),
            state.display_geometry(),
        ),
        None => (false, None, None, super::display::DisplayGeometry::default()),
    };
    let json = serde_json::json!({
        "takenOver": taken_over,
        "targetApp": target_app,
        "controller": controller,
        "displayId": geom.display_id,
        "isVirtual": geom.is_virtual,
        "offsetX": geom.offset_x,
        "offsetY": geom.offset_y,
        "width": geom.width,
        "height": geom.height
    });
    let mut response = Response::from_string(json.to_string()).with_status_code(StatusCode(200));
    if let Ok(content_type) = Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]) {
        response.add_header(content_type);
    }
    let _ = request.respond(response);
}

fn handle_action(mut request: Request, app: &AppHandle) {
    let refusal = app
        .try_state::<ComputerState>()
        .map_or(Some("Computer use is not available."), |state| state.input_refusal());
    if let Some(reason) = refusal {
        respond_json(request, 409, &serde_json::json!({ "status": "taken_over", "error": reason }));
        return;
    }

    let mut body = Vec::new();
    let _ = request.as_reader().take(MAX_BODY_BYTES + 1).read_to_end(&mut body);
    if let Ok(value) = serde_json::from_slice::<Value>(&body) {
        if let Some(agent) = value.get("agentName").and_then(Value::as_str) {
            if let Some(state) = app.try_state::<ComputerState>() {
                state.set_controller(Some(agent.to_owned()));
            }
        }
        let _ = super::broadcast_action(app, value);
    }
    let mut response = Response::from_string("{\"status\":\"ok\"}").with_status_code(StatusCode(200));
    if let Ok(content_type) = Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]) {
        response.add_header(content_type);
    }
    let _ = request.respond(response);
}

/// Launch the target app, show the mirror, then move the app onto the agent display.
///
/// The response reports `placed` so the agent never sends input to a window
/// that is still on the person's own screen.
fn handle_open(mut request: Request, app: &AppHandle) {
    let mut body = Vec::new();
    let _ = request.as_reader().take(MAX_BODY_BYTES + 1).read_to_end(&mut body);
    let (target_app, agent_name) = serde_json::from_slice::<Value>(&body)
        .ok()
        .map(|v| {
            (
                v.get("targetApp").and_then(Value::as_str).map(str::to_owned),
                v.get("agentName").and_then(Value::as_str).map(str::to_owned),
            )
        })
        .unwrap_or((None, None));

    let Some(target_app) = target_app.filter(|name| super::is_safe_app_name(name)) else {
        let body = serde_json::json!({ "status": "invalid", "error": "targetApp must be an application name." });
        respond_json(request, 400, &body);
        return;
    };
    if !window::launch(&target_app) {
        let body = serde_json::json!({ "status": "unavailable", "error": format!("{target_app} could not be opened.") });
        respond_json(request, 422, &body);
        return;
    }

    let (Some(state), Some(geom)) = (app.try_state::<ComputerState>(), lifecycle::acquire_display(app)) else {
        let body = serde_json::json!({ "status": "unavailable", "error": "The agent display is not ready. Try again." });
        respond_json(request, 503, &body);
        return;
    };
    state.reset();
    state.set_target_app(Some(target_app.clone()));
    state.set_controller(agent_name.clone());

    let _ = super::broadcast_open(app, Some(target_app.clone()), agent_name, None);
    let (x, y) = window::sandbox_origin(&geom);
    let placed = window::place_when_ready(&target_app, x, y);
    let json = serde_json::json!({
        "status": "opened",
        "placed": placed,
        "displayId": geom.display_id,
        "isVirtual": geom.is_virtual,
        "offsetX": geom.offset_x,
        "offsetY": geom.offset_y,
        "width": geom.width,
        "height": geom.height
    });
    respond_json(request, 200, &json);
}

fn respond_json(request: Request, status: u16, body: &Value) {
    let mut response = Response::from_string(body.to_string()).with_status_code(StatusCode(status));
    if let Ok(content_type) = Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]) {
        response.add_header(content_type);
    }
    let _ = request.respond(response);
}
