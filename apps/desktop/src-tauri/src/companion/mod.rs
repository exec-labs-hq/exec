//! The call pill, outside the Console window.
//!
//! The optional idle tab and live call controls share one native window in the chosen desktop corner.
//!
//! ```text
//!   Console (owns the call) -- companion_sync --> shell --> companion window (draws the pill)
//!   Console <-- companion://action -- shell <-- companion_action -- companion window
//!   Console <-- companion://choose -- shell <-- companion_choose -- companion window (place, agent, model, effort)
//! ```
//!
//! The Console stays the only owner of call state. The shell keeps the last state it was given so a
//! window created a moment late still draws the right thing, and decides nothing else.

mod choices;
pub mod commands;
mod corner;
mod corner_window;
mod destinations;
mod dismiss;
mod drag;
mod drop_targets;
mod evict;
mod frame;
mod menu;
#[cfg(target_os = "macos")]
mod menu_dispatch;
mod models;
pub(crate) mod panel;
mod placement;
mod saved;
mod state;
mod window;

pub use state::CompanionStore;

/// Window label. Capabilities and the caller checks key on it.
pub(crate) const COMPANION_LABEL: &str = "companion";
/// Sent to the companion window whenever the state changes (`null` when hidden).
pub(crate) const STATE_EVENT: &str = "companion://state";
/// Sent to the Console when a control on the pill is used.
pub(crate) const ACTION_EVENT: &str = "companion://action";
/// Sent to the Console when a place, agent, model or effort is picked on the pill: `{kind, id}`.
pub(crate) const CHOOSE_EVENT: &str = "companion://choose";
/// Sent to the pill when the person clicked outside it while a menu was open.
pub(crate) const DISMISS_EVENT: &str = "companion://dismiss";
/// Native corner orientation, independent of the Console-owned call state.
pub(crate) const CORNER_EVENT: &str = "companion://corner";
/// Native tracking feedback, including an ordered revision for begin/end races.
pub(crate) const DRAG_EVENT: &str = "companion://drag";

/// Revoke live and idle voice controls on sign-out while keeping the saved desktop corner.
pub fn clear(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(store) = app.try_state::<CompanionStore>() {
        store.clear();
        window::hide(app);
    }
}

/// Synchronize the companion window when corner dictation ownership changes.
pub(crate) fn sync_dictation(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Some(store) = app.try_state::<CompanionStore>() else {
        return;
    };
    if store.state().is_some() {
        return;
    }
    let _ = window::sync(app);
}

pub(crate) fn is_window_focused(app: &tauri::AppHandle, label: &str) -> bool {
    use tauri::Manager;
    let target = app.clone();
    let name = label.to_owned();
    window::on_main(app, move || {
        Ok(target
            .get_webview_window(&name)
            .is_some_and(|window| window.is_focused().unwrap_or(false)))
    })
    .unwrap_or(false)
}
