//! The commands behind the floating pill. Each checks who is calling.

use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State, Webview};

use super::choices::ChoiceKind;
use super::corner::Corner;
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

fn voice_unlocked(app: &AppHandle) -> bool {
    app.try_state::<Arc<crate::voice_settings::VoiceSettingsState>>()
        .is_some_and(|s| s.voice_unlocked())
}

/// Console only. A live state shows the pill; idle shows the optional launcher or hides it.
#[tauri::command(rename_all = "snake_case")]
pub async fn companion_sync(
    app: AppHandle,
    webview: Webview,
    store: State<'_, CompanionStore>,
    state: Option<CompanionState>,
    launcher: Option<bool>,
) -> Result<(), String> {
    called_by(&webview, CONSOLE_LABEL)?;
    if !voice_unlocked(&app) {
        store.clear();
        return tauri::async_runtime::spawn_blocking(move || window::sync(&app))
            .await
            .map_err(|error| error.to_string())?;
    }
    if let Some(next) = &state {
        next.validate()?;
    }
    store.set_presentation(state, launcher.unwrap_or(false));
    tauri::async_runtime::spawn_blocking(move || window::sync(&app))
        .await
        .map_err(|error| error.to_string())?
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

/// Pill only. The shell's current corner, including when there is no live call state.
#[tauri::command(rename_all = "snake_case")]
pub fn companion_corner(
    webview: Webview,
    store: State<'_, CompanionStore>,
) -> Result<Corner, String> {
    called_by(&webview, COMPANION_LABEL)?;
    Ok(store.corner().unwrap_or_default())
}

/// Pill only. Native drag feedback, including when the window reloads during a gesture.
#[tauri::command(rename_all = "snake_case")]
pub fn companion_drag_feedback(
    webview: Webview,
    store: State<'_, CompanionStore>,
) -> Result<super::drag::DragFeedback, String> {
    called_by(&webview, COMPANION_LABEL)?;
    Ok(store.drag_feedback())
}

/// Pill only. Record drag intent before the platform queues its native drag loop.
#[tauri::command(rename_all = "snake_case")]
pub fn companion_drag(
    app: AppHandle,
    webview: Webview,
    store: State<'_, CompanionStore>,
) -> Result<(), String> {
    called_by(&webview, COMPANION_LABEL)?;
    if store.menu_open() {
        return Err("Close the menu before moving voice controls.".into());
    }
    let window = app
        .get_webview_window(COMPANION_LABEL)
        .ok_or("Voice controls aren't available.")?;
    let feedback = store.begin_drag_feedback();
    let start = || {
        super::drag::emit(&app, feedback)?;
        // A missing visual hint must not prevent the person from moving their controls.
        if super::drop_targets::show(&app, feedback.revision).is_err() {
            tracing::warn!(target: "companion", "could not show companion drop targets");
        }
        store.persist_after_move(app.clone(), true);
        window.start_dragging().map_err(|error| error.to_string())
    };
    if let Err(error) = start() {
        super::drag::finish(&app, &store, feedback.revision);
        return Err(error);
    }
    Ok(())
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

/// Pill controls belong to the call, which the Console owns, so each is passed to it.
/// Open also brings the Console to the front first; the Console then decides what it shows, because
/// only it knows which conversation the spoken request went to.
#[tauri::command(rename_all = "snake_case")]
pub async fn companion_action(
    app: AppHandle,
    webview: Webview,
    action: CompanionAction,
    store: State<'_, CompanionStore>,
) -> Result<(), String> {
    // Voice can reveal a manual terminal handoff from the Console itself.
    if action == CompanionAction::OpenConsole && webview.label() == CONSOLE_LABEL {
        called_by(&webview, CONSOLE_LABEL)?;
        return show_console(app).await;
    }
    called_by(&webview, COMPANION_LABEL)?;
    if action == CompanionAction::StartVoice {
        if !voice_unlocked(&app) {
            return Err("Voice is not available yet.".into());
        }
        if !store.can_start_voice() {
            return Err("Voice is already active or unavailable.".into());
        }
    }
    if matches!(
        action,
        CompanionAction::OpenConsole | CompanionAction::OpenBots
    ) {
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
