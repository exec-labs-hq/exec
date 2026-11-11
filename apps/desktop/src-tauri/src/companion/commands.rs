//! The commands behind the floating pill. Each checks who is calling.

use tauri::{AppHandle, Emitter, Manager, State, Webview};

use super::choices::ChoiceKind;
use super::placement::MenuSide;
use super::state::{CompanionAction, CompanionState, CompanionStore};
use super::{menu, window, ACTION_EVENT, CHOOSE_EVENT, COMPANION_LABEL};
use crate::ui_webview::is_primary;

const CONSOLE_LABEL: &str = "console";
const NOT_ALLOWED: &str = "That is not available here.";

fn called_by(webview: &Webview, label: &str) -> Result<(), String> {
    if webview.label() == label && is_primary(webview) {
        Ok(())
    } else {
        Err(NOT_ALLOWED.into())
    }
}

/// Console only. `Some` shows the pill with this state, `None` hides it.
#[tauri::command(rename_all = "snake_case")]
pub async fn companion_sync(
    app: AppHandle,
    webview: Webview,
    store: State<'_, CompanionStore>,
    state: Option<CompanionState>,
) -> Result<(), String> {
    called_by(&webview, CONSOLE_LABEL)?;
    match state {
        Some(next) => {
            next.validate()?;
            store.set_state(Some(next.clone()));
            if crate::qa::isolated() {
                tauri::async_runtime::spawn_blocking(move || {
                    let store = app.state::<CompanionStore>();
                    window::show(&app, &store, &next)
                })
                .await
                .map_err(|error| error.to_string())?
            } else {
                window::show(&app, &store, &next)
            }
        }
        None => {
            store.set_state(None);
            window::hide(&app, &store);
            Ok(())
        }
    }
}

/// Pill only. What to draw right now, for a window that opened after the last change.
#[tauri::command(rename_all = "snake_case")]
pub fn companion_state(
    webview: Webview,
    store: State<'_, CompanionStore>,
) -> Result<Option<CompanionState>, String> {
    called_by(&webview, COMPANION_LABEL)?;
    Ok(store.state())
}

/// Bring the Console to the front and make Exec the active app. Showing the window alone is not
/// enough: while the Console is hidden Exec runs as a background app, and a window shown without
/// activating it can appear behind other apps or in another Space. `show_exec_console_window` is the
/// one place that does both, and is what every other way into the Console already uses.
async fn show_console(app: AppHandle) -> Result<(), String> {
    if crate::qa::isolated() {
        return tauri::async_runtime::spawn_blocking(move || {
            crate::qa::show_isolated(&app, CONSOLE_LABEL)
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    if crate::show_exec_console_window(&app, None, true) {
        Ok(())
    } else {
        Err("Couldn't open Exec. Try again.".into())
    }
}

/// Pill only. Every control belongs to the call, which the Console owns, so each is passed to it.
/// Open also brings the Console to the front first; the Console then decides what it shows, because
/// only it knows which conversation the spoken request went to.
#[tauri::command(rename_all = "snake_case")]
pub async fn companion_action(
    app: AppHandle,
    webview: Webview,
    action: CompanionAction,
) -> Result<(), String> {
    called_by(&webview, COMPANION_LABEL)?;
    if action == CompanionAction::OpenConsole {
        show_console(app.clone()).await?;
    }
    app.emit_to(CONSOLE_LABEL, ACTION_EVENT, action)
        .map_err(|error| error.to_string())
}

/// Pill only. The person picked a place, a model or an effort for spoken work. Only a pick the
/// Console offered is passed on, and the Console checks it again, because it owns the call.
#[tauri::command(rename_all = "snake_case")]
pub fn companion_choose(
    app: AppHandle,
    webview: Webview,
    store: State<'_, CompanionStore>,
    kind: ChoiceKind,
    id: String,
) -> Result<(), String> {
    called_by(&webview, COMPANION_LABEL)?;
    if !store.state().is_some_and(|state| state.offers(kind, &id)) {
        return Err("That is not available.".into());
    }
    app.emit_to(
        CONSOLE_LABEL,
        CHOOSE_EVENT,
        serde_json::json!({ "kind": kind, "id": id }),
    )
    .map_err(|error| error.to_string())
}

/// Pill only. Make room for a menu (`extra` points, 0 to close it) and say which side
/// of the pill it is on. It changes only the window's size and place, never what the call does.
#[tauri::command(rename_all = "snake_case")]
pub fn companion_menu(
    app: AppHandle,
    webview: Webview,
    store: State<'_, CompanionStore>,
    extra: u32,
) -> Result<MenuSide, String> {
    called_by(&webview, COMPANION_LABEL)?;
    menu::resize(&app, &store, extra)
}

/// Pill only. Which side of the pill a menu of `extra` points would open on. It changes nothing.
#[tauri::command(rename_all = "snake_case")]
pub fn companion_menu_side(
    app: AppHandle,
    webview: Webview,
    store: State<'_, CompanionStore>,
    extra: u32,
) -> Result<MenuSide, String> {
    called_by(&webview, COMPANION_LABEL)?;
    menu::side_for(&app, &store, extra)
}
