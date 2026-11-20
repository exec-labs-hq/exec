//! Browser ownership while the Console or a profile reloads.

use tauri::{AppHandle, Manager};

use super::closing::{close_tab_with_owner, close_webview};
use super::retry::CloseRetryOwner;
use super::BrowserState;

/// Close a profile-reload page while preserving its tab model and, for an
/// agent page, the session-owned lifecycle. The replacement may fail after the
/// old WebKit child has closed; keeping this state lets the still-mounted UI
/// recreate it and keeps the MCP snapshot truthful in the meantime.
pub(super) fn close_page_for_reload(
    app: &AppHandle,
    state: &BrowserState,
    label: &str,
) -> Result<bool, String> {
    let known = state
        .tabs
        .lock()
        .map_err(|_| "Browser state is unavailable.".to_owned())?
        .contains_key(label);
    if !known {
        return Ok(false);
    }
    if let Some(webview) = app.get_webview(label) {
        close_webview(&webview)?;
    }
    state.set_visible(label, false);
    Ok(true)
}

/// Remove normal pages before the Console UI reloads. An agent page remains
/// under its live MCP session, then the recreated UI restores its tab from the
/// native snapshot. A normal page has no owner after reload, so close recovery
/// restarts Exec if bounded retries cannot remove it.
pub(crate) fn release_all_tabs(app: &AppHandle) {
    let state = app.state::<BrowserState>();
    state.forget_console_admissions();
    let labels: Vec<String> = match state.tabs.lock() {
        Ok(tabs) => tabs.keys().cloned().collect(),
        Err(_) => return,
    };
    for label in labels {
        if state.is_agent_owned(&label) {
            if let Some(webview) = app.get_webview(&label) {
                if webview.hide().is_ok() {
                    state.set_visible(&label, false);
                }
            }
            continue;
        }
        let _ = close_tab_with_owner(app, &state, &label, CloseRetryOwner::ConsoleReload);
    }
}
