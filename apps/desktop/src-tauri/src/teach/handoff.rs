//! Explicit Stage actions. Only successful correlated navigation retires the Stage.
use super::{
    ownership,
    state::{TeachState, ASK_EVENT, CONSOLE, OPEN_EVENT},
    windows,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Webview};

fn owner(app: &AppHandle, state: &TeachState) -> Result<ownership::Owner, String> {
    let owner = state
        .navigation
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .owner()
        .ok_or(ownership::UNAVAILABLE)?;
    if !owner.current(app) {
        return Err(ownership::UNAVAILABLE.into());
    }
    Ok(owner)
}
pub(super) fn ask(
    app: &AppHandle,
    view: &Webview,
    state: &TeachState,
    text: String,
) -> Result<(), String> {
    if view.label() != windows::STAGE_LABEL || !crate::ui_webview::is_primary(view) {
        return Err(ownership::UNAVAILABLE.into());
    }
    let owner = owner(app, state)?;
    let text = super::state::clean_question(&text).ok_or("That question is not valid.")?;
    app.emit_to(
        CONSOLE,
        ASK_EVENT,
        serde_json::json!({ "text": text, "conversationId": owner.conversation_id }),
    )
    .map_err(|e| e.to_string())
}
pub(super) async fn open(
    app: &AppHandle,
    view: &Webview,
    completed: Option<u64>,
) -> Result<(), String> {
    let state = app.state::<TeachState>();
    let captured = owner(app, &state)?;
    if let Some(id) = completed {
        if !crate::ui_webview::is_console(view) {
            return Err(ownership::UNAVAILABLE.into());
        }
        if !state
            .navigation
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .complete(id, &captured)
        {
            return Err(ownership::UNAVAILABLE.into());
        }
        return Ok(());
    }
    if view.label() != windows::STAGE_LABEL || !crate::ui_webview::is_primary(view) {
        return Err(ownership::UNAVAILABLE.into());
    }
    let (id, done) = state
        .navigation
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .handoff()
        .ok_or(ownership::UNAVAILABLE)?;
    app.emit_to(
        CONSOLE,
        OPEN_EVENT,
        serde_json::json!({ "conversationId": captured.conversation_id, "handoffId": id }),
    )
    .map_err(|e| e.to_string())?;
    tokio::time::timeout(Duration::from_secs(10), done)
        .await
        .map_err(|_| "Couldn't open this conversation. Try again.")?
        .map_err(|_| ownership::UNAVAILABLE)?;
    if !captured.current(app)
        || state
            .navigation
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .owner()
            .as_ref()
            != Some(&captured)
    {
        return Err(ownership::UNAVAILABLE.into());
    }
    if !crate::show_exec_console_window(app, None, true) {
        return Err("Couldn't open Exec. Try again.".into());
    }
    if let Some(stage) = app.get_webview_window(windows::STAGE_LABEL) {
        stage.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}
