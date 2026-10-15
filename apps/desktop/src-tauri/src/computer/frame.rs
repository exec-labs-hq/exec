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

use super::state::ComputerState;
use super::{capture, display::DisplayGeometry};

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
    let revision = state.revision();
    let geometry = state.display_geometry();
    let jpeg = capture::capture(&geometry)?.jpeg(MIRROR_QUALITY)?;
    publish_current(&state, revision, geometry, jpeg)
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

/// A capture must still belong to the same session and display when published.
pub(super) fn publish_current<T>(
    state: &ComputerState,
    revision: u64,
    geometry: DisplayGeometry,
    value: T,
) -> Option<T> {
    (state.is_current(revision) && state.is_active() && state.display_geometry() == geometry)
        .then_some(value)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn close_during_capture_discards_the_old_frame_even_after_reopen() {
        let state = ComputerState::default();
        state.set_target_app(Some("Calculator".into()));
        let revision = state.revision();
        let geometry = state.display_geometry();
        let captured = vec![1, 2, 3];
        state.end_session();
        state.set_target_app(Some("Calculator".into()));
        assert!(publish_current(&state, revision, geometry, captured).is_none());
    }
    #[test]
    fn unchanged_session_can_publish_its_frame() {
        let state = ComputerState::default();
        state.set_target_app(Some("Calculator".into()));
        assert_eq!(
            publish_current(
                &state,
                state.revision(),
                state.display_geometry(),
                vec![1, 2, 3]
            ),
            Some(vec![1, 2, 3])
        );
    }
}
