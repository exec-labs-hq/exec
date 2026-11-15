//! What the Console tells the shell about a spoken request. The Console is the only caller of each.
//!
//! The Console owns the call, so it decides when a spoken request has been handed to a conversation
//! and when it is over. The shell decides nothing beyond what the grants allow.

use tauri::{AppHandle, State, Webview};

use super::state::TeachState;
use crate::ui_webview::is_console;

const NOT_ALLOWED: &str = "That is not available here.";

fn from_console(webview: &Webview) -> Result<(), String> {
    if is_console(webview) {
        Ok(())
    } else {
        Err(NOT_ALLOWED.into())
    }
}

/// Allow the agent in `conversation_id` to look at the screen for the spoken request that was just
/// delivered to it.
#[tauri::command(rename_all = "snake_case")]
pub async fn teach_begin(
    app: AppHandle,
    webview: Webview,
    state: State<'_, TeachState>,
    conversation_id: String,
) -> Result<(), String> {
    from_console(&webview)?;
    let owner = super::ownership::resolve(&app, &conversation_id).await?;
    state
        .with(|grants, now| grants.begin(&conversation_id, owner, now))
        .map_err(|refusal| refusal.message())
}

/// The request is over: stop allowing this conversation to look at the screen.
#[tauri::command(rename_all = "snake_case")]
pub fn teach_end(
    webview: Webview,
    state: State<'_, TeachState>,
    conversation_id: String,
) -> Result<(), String> {
    from_console(&webview)?;
    state.with(|grants, _| grants.end(&conversation_id));
    Ok(())
}
