//! The `exec-computer://` scheme: the live frame the Console's mirror shows.
//!
//! Only the Console webview is answered, so a page in the built-in browser can
//! never load the agent display. A frame is served only while a session is
//! open: outside one the geometry falls back to the person's own display,
//! which must never be captured. Capture runs off the main thread, one at a time.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{AppHandle, Manager, UriSchemeContext, UriSchemeResponder, Wry};

use super::capture;
use super::state::ComputerState;

pub const SCHEME: &str = "exec-computer";
/// The mirror's frame address, as the macOS webview names a custom scheme.
pub const FRAME_URL: &str = "exec-computer://localhost/frame";

const CONSOLE_WEBVIEW: &str = "console";
const MIRROR_QUALITY: f64 = 0.7;

static CAPTURING: AtomicBool = AtomicBool::new(false);

pub fn handle(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    if context.webview_label() != CONSOLE_WEBVIEW {
        return responder.respond(status(StatusCode::FORBIDDEN));
    }
    if request.uri().path() != "/frame" {
        return responder.respond(status(StatusCode::NOT_FOUND));
    }
    // The mirror asks again on its next tick, so a busy answer loses nothing.
    if CAPTURING.swap(true, Ordering::AcqRel) {
        return responder.respond(status(StatusCode::SERVICE_UNAVAILABLE));
    }
    let app = context.app_handle().clone();
    let spawned = thread::Builder::new()
        .name("computer-frame".to_owned())
        .spawn(move || {
            let jpeg = catch_unwind(AssertUnwindSafe(|| current_frame(&app)))
                .ok()
                .flatten();
            CAPTURING.store(false, Ordering::Release);
            responder.respond(match jpeg {
                Some(jpeg) => jpeg_response(jpeg),
                None => status(StatusCode::NOT_FOUND),
            });
        });
    // Only when the OS cannot create a thread: this request fails, and the
    // mirror asks again on its next tick.
    if spawned.is_err() {
        CAPTURING.store(false, Ordering::Release);
    }
}

fn current_frame(app: &AppHandle) -> Option<Vec<u8>> {
    let state = app
        .try_state::<ComputerState>()
        .filter(|state| state.is_active())?;
    capture::capture(&state.display_geometry())?.jpeg(MIRROR_QUALITY)
}

fn jpeg_response(jpeg: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "no-store")
        .body(jpeg)
        .unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR))
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = code;
    response
}
