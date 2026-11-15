//! What the Console tells the shell about a spoken request. The Console is the only caller of each.
//!
//! The Console owns the call, so it decides when a spoken request has been handed to a conversation
//! and when it is over. The shell decides nothing beyond what the grants allow.

use std::sync::Arc;
use tauri::{AppHandle, Manager, State, Webview};

use super::grants::Refusal;
use super::state::ScreenGrantState;
use crate::ui_webview::is_console;

const NOT_ALLOWED: &str = "That is not available here.";

fn from_console(webview: &Webview) -> Result<(), String> {
    if is_console(webview) {
        Ok(())
    } else {
        Err(NOT_ALLOWED.into())
    }
}

pub(super) fn live_call_active(app: &AppHandle) -> bool {
    app.try_state::<Arc<crate::BridgeSlot>>()
        .and_then(|slot| slot.get("screen_grant_begin"))
        .is_some_and(|bridge| bridge.has_live_call())
}

/// Open `lease_id` allowing the agent in `conversation_id` to look at the screen for a spoken request.
#[tauri::command(rename_all = "snake_case")]
pub async fn screen_grant_begin(
    app: AppHandle,
    webview: Webview,
    state: State<'_, ScreenGrantState>,
    conversation_id: String,
    lease_id: String,
) -> Result<(), String> {
    from_console(&webview)?;
    if !live_call_active(&app) {
        return Err(Refusal::NotGranted.message());
    }
    let started_generation = state.with(|grants, _| grants.generation());
    let owner = super::ownership::resolve(&app, &conversation_id).await?;
    if !live_call_active(&app) {
        return Err(Refusal::NotGranted.message());
    }
    state
        .with(|grants, now| {
            grants.begin_at_generation(&conversation_id, &lease_id, owner, now, started_generation)
        })
        .map_err(|refusal| refusal.message())
}

/// Release `lease_id` on `conversation_id` once its spoken request is over.
#[tauri::command(rename_all = "snake_case")]
pub fn screen_grant_end(
    webview: Webview,
    state: State<'_, ScreenGrantState>,
    conversation_id: String,
    lease_id: String,
) -> Result<(), String> {
    from_console(&webview)?;
    state.with(|grants, now| grants.end(&conversation_id, &lease_id, now));
    Ok(())
}
