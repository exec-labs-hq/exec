//! Move one canvas into its own window and back.
//!
//! A canvas lives in the console's React tree, so unlike a browser page it
//! cannot be reparented. Instead the console closes its session, opens a
//! popout window that admits the same project on its own, and the popout
//! closes its session again before the console readmits it. Only one window
//! ever holds a project open.
//!
//! ```text
//!   console ── studio_popout_open ──▶ popout window (own canvas session)
//!      ▲                                    │
//!      └── studio://popout-returned ◀── studio_popout_return
//!                                           ▲
//!        window ✕ / console tab ✕ ── studio://popout-close-requested
//!        window focus ── studio://popout-focused ──▶ console
//! ```

#[path = "popout_window.rs"]
mod window;

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::ui_webview::CallerWebview;
use serde::Serialize;
use tauri::webview::WebviewWindowBuilder;
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewUrl};

const CONSOLE_LABEL: &str = "console";
const POPOUT_PREFIX: &str = "canvas-popout-";
const MAX_TAB_ID_LEN: usize = 64;
/// The popout receives the tab's durable identity on its address; keep it small.
const MAX_PAYLOAD_BYTES: usize = 4096;
/// A second ✕ after this long means the popout never answered the first one.
const UNRESPONSIVE_AFTER: Duration = Duration::from_secs(2);

static PENDING_CLOSE: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TabPayload<'a> {
    tab_id: &'a str,
}

pub(crate) fn popout_window_label(tab_id: &str) -> String {
    format!("{POPOUT_PREFIX}{tab_id}")
}

/// The canvas tab a popout window hosts, if `window_label` names a popout.
pub(crate) fn popout_tab_id(window_label: &str) -> Option<&str> {
    window_label
        .strip_prefix(POPOUT_PREFIX)
        .filter(|id| valid_tab_id(id))
}

/// Windows that may hold canvas sessions and receive canvas events.
pub(crate) fn is_studio_window(label: &str) -> bool {
    label == CONSOLE_LABEL || popout_tab_id(label).is_some()
}

pub(crate) fn is_studio_target(target: &EventTarget) -> bool {
    match target {
        EventTarget::AnyLabel { label }
        | EventTarget::Window { label }
        | EventTarget::Webview { label }
        | EventTarget::WebviewWindow { label } => is_studio_window(label),
        _ => false,
    }
}

/// Publish a canvas event to every window that can hold a canvas.
///
/// Each window's owner ignores projects it does not hold, so broadcasting is
/// safe and keeps routing out of the event worker.
pub(crate) fn emit_studio<S: Serialize + Clone>(app: &AppHandle, event: &str, payload: S) {
    let _ = app.emit_filter(event, payload, is_studio_target);
}

fn valid_tab_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_TAB_ID_LEN
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':'))
}

/// The popout page: the console bundle in its standalone canvas or player face.
fn popout_page(payload: &str) -> Result<String, String> {
    if payload.is_empty() || payload.len() > MAX_PAYLOAD_BYTES {
        return Err("That canvas cannot be opened in a window.".into());
    }
    let query_key = if window::player_popout_title(payload)?.is_some() {
        "standalone_player"
    } else if window::tab_popout_title(payload)?.is_some() {
        "standalone_tab"
    } else {
        "standalone_canvas"
    };
    let mut page = tauri::Url::parse("http://localhost/console.html").map_err(|e| e.to_string())?;
    page.query_pairs_mut().append_pair(query_key, payload);
    Ok(format!("console.html?{}", page.query().unwrap_or_default()))
}

fn require_console(webview: &CallerWebview) -> Result<(), String> {
    if crate::ui_webview::is_primary(webview) && webview.label() == CONSOLE_LABEL {
        Ok(())
    } else {
        Err("This action is unavailable here.".into())
    }
}

/// Open the canvas in its own window, sized like the Exec window.
///
/// `payload` is the tab's durable identity as JSON; the popout parses it.
#[tauri::command]
pub async fn studio_popout_open(
    app: AppHandle,
    webview: CallerWebview,
    tab_id: String,
    payload: String,
) -> Result<(), String> {
    require_console(&webview)?;
    if !valid_tab_id(&tab_id) {
        return Err("That canvas cannot be opened in a window.".into());
    }
    let label = popout_window_label(&tab_id);
    if let Some(existing) = app.get_window(&label) {
        return window::show_existing(&app, &label, &existing).await;
    }
    let window = webview.window();
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window
        .inner_size()
        .map_err(|e| e.to_string())?
        .to_logical::<f64>(scale);
    let player_title = window::player_popout_title(&payload)?;
    let (win_title, init_w, init_h, min_w, min_h) = if let Some(title) = player_title {
        (title, 720.0, 460.0, 480.0, 320.0)
    } else {
        // Canvas and tab windows open at the size of the Exec window they leave.
        let title = window::tab_popout_title(&payload)?.unwrap_or_else(|| "Exec Canvas".to_owned());
        (title, size.width, size.height, 640.0, 480.0)
    };
    let plan = crate::qa::new_window_plan(crate::qa::isolated());
    let mut builder =
        WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(popout_page(&payload)?.into()))
            .title(win_title)
            .inner_size(init_w, init_h)
            .min_inner_size(min_w, min_h)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    if plan.center {
        builder = builder.center();
    }
    if !plan.visible {
        builder = builder.visible(false).focused(false);
    }
    if !plan.focusable {
        builder = builder.focusable(false);
    }
    let created = builder.build().map_err(|e| e.to_string())?;
    if plan.place_on_virtual_display {
        if let Err(error) = window::place_isolated(&app, &label).await {
            // Only the window created above; never an existing one.
            let _ = created.destroy();
            return Err(error);
        }
    }
    Ok(())
}

/// Ask a popout to settle its canvas and return it to the console.
#[tauri::command]
pub async fn studio_popout_request_return(
    app: AppHandle,
    webview: CallerWebview,
    tab_id: String,
) -> Result<(), String> {
    require_console(&webview)?;
    if !valid_tab_id(&tab_id) {
        return Err("That canvas is not in a window.".into());
    }
    request_return(&app, &popout_window_label(&tab_id));
    Ok(())
}

/// Called by the popout once its canvas session is closed: hand the tab back
/// to the console and close the popout.
#[tauri::command]
pub async fn studio_popout_return(app: AppHandle, webview: CallerWebview) -> Result<(), String> {
    if !crate::ui_webview::is_primary(&webview) {
        return Err("This action is unavailable here.".into());
    }
    let label = webview.label().to_owned();
    let tab_id = popout_tab_id(&label).ok_or("This action is unavailable here.")?;
    finish_return(&app, &label, tab_id)
}

/// A popout's ✕: ask its renderer to settle and return. A renderer that never
/// answers must not leave a dead control, so a second ✕ after a pause forces
/// the window shut. Returns false for windows that are not popouts.
pub fn handle_close_requested(app: &AppHandle, window_label: &str) -> bool {
    let Some(tab_id) = popout_tab_id(window_label) else {
        return false;
    };
    if unresponsive(window_label) {
        let _ = finish_return(app, window_label, tab_id);
    } else {
        request_return(app, window_label);
    }
    true
}

/// A popout took focus: tell the console, so Voice can follow the window the person is in.
pub fn note_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if !matches!(event, tauri::WindowEvent::Focused(true)) {
        return;
    }
    if let Some(tab_id) = popout_tab_id(window.label()) {
        let _ = window.app_handle().emit_to(
            CONSOLE_LABEL,
            "studio://popout-focused",
            TabPayload { tab_id },
        );
    }
}

fn request_return(app: &AppHandle, window_label: &str) {
    note_request(window_label);
    let _ = app.emit_to(window_label, "studio://popout-close-requested", ());
}

fn finish_return(app: &AppHandle, window_label: &str, tab_id: &str) -> Result<(), String> {
    forget_request(window_label);
    crate::artifacts::page::commands::release_window_pages(app, window_label);
    let _ = app.emit_to(
        CONSOLE_LABEL,
        "studio://popout-returned",
        TabPayload { tab_id },
    );
    if let Some(console) = app.get_window(CONSOLE_LABEL) {
        let _ = console.show();
        if !crate::qa::isolated() {
            let _ = console.set_focus();
        }
    }
    match app.get_window(window_label) {
        Some(popout) => popout.destroy().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

fn with_pending<T>(work: impl FnOnce(&mut HashMap<String, Instant>) -> T) -> T {
    let mut guard = PENDING_CLOSE.lock().unwrap_or_else(|e| e.into_inner());
    work(guard.get_or_insert_with(HashMap::new))
}

fn note_request(label: &str) {
    with_pending(|pending| {
        pending.entry(label.to_owned()).or_insert_with(Instant::now);
    });
}

fn forget_request(label: &str) {
    with_pending(|pending| {
        pending.remove(label);
    });
}

fn unresponsive(label: &str) -> bool {
    with_pending(|pending| {
        pending
            .get(label)
            .is_some_and(|since| since.elapsed() >= UNRESPONSIVE_AFTER)
    })
}

#[cfg(test)]
#[path = "popout_tests.rs"]
mod tests;
