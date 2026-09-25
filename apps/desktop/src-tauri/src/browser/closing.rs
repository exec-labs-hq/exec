//! Closing browser tabs and their pages.
//!
//! ```text
//!   browser_close ─────▶ close_tab: page + its popout window
//!   reload after a profile switch ─▶ close_page: the page only, reopened in place
//!   Console reload ────▶ release_all_tabs: every tab, as no UI is left to own them
//! ```

use tauri::{AppHandle, Manager, State};

use super::popout::popout_window_label;
use super::profile::BrowserProfile;
use super::BrowserState;

/// Destroy the webview and forget its navigation state. Idempotent: closing a
/// tab whose webview is already gone is a no-op, never an error.
#[tauri::command]
pub fn browser_close(
    app: AppHandle,
    state: State<'_, BrowserState>,
    label: String,
) -> Result<(), String> {
    close_tab(&app, &state, &label)
}

fn close_tab(app: &AppHandle, state: &BrowserState, label: &str) -> Result<(), String> {
    if !close_page(app, state, label)? {
        return Ok(());
    }
    // A tab closed while its page is in a popout takes the popout with it.
    if let Some(popout) = app.get_window(&popout_window_label(label)) {
        popout.destroy().map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Close a tab's page and forget its state. False if it was not open.
pub(super) fn close_page(
    app: &AppHandle,
    state: &BrowserState,
    label: &str,
) -> Result<bool, String> {
    let known = state
        .tabs
        .lock()
        .map(|mut tabs| tabs.remove(label).is_some())
        .unwrap_or(false);
    if !known {
        return Ok(false);
    }
    if state.active_label().as_deref() == Some(label) {
        state.set_active(None);
    }
    if let Some(profile) = app.try_state::<BrowserProfile>() {
        profile.forget_tab(label);
    }
    if let Some(webview) = app.get_webview(label) {
        webview.close().map_err(|error| error.to_string())?;
    }
    Ok(true)
}

/// Close every browser tab, for a Console that is (re)loading its UI.
///
/// The Console owns every browser tab and never restores them across a load,
/// so after a reload no UI is left to place, hide, or close their native pages.
/// Left alone, they float over the new UI forever. Best-effort per tab: one
/// failed close never keeps the rest open.
pub(crate) fn release_all_tabs(app: &AppHandle) {
    let state = app.state::<BrowserState>();
    let labels: Vec<String> = match state.tabs.lock() {
        Ok(tabs) => tabs.keys().cloned().collect(),
        Err(_) => return,
    };
    for label in labels {
        let _ = close_tab(app, &state, &label);
    }
}
