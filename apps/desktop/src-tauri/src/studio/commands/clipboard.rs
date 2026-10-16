//! Copy and Paste commands (contracts 8.5.1): finite, Console-only, no paths or bytes cross IPC.
use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tauri::State;

use super::admission;
use crate::studio::{clipboard, host::errors, import_job::Point, state::StudioState, validation};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_clipboard_copy(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    node_ids: Vec<String>,
) -> Result<Value, ServiceError> {
    clipboard::validate_node_ids(&node_ids)?;
    let (deadline, _admission) = admission(&webview, &state).await?;
    clipboard::run_copy(&state, deadline, project_id, client_id, node_ids).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_clipboard_paste(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    state_vector: Option<String>,
    at: Option<Point>,
) -> Result<Value, ServiceError> {
    if let Some(vector) = &state_vector {
        validation::validate_update(vector)?;
    }
    if at
        .as_ref()
        .is_some_and(|at| !at.x.is_finite() || !at.y.is_finite())
    {
        return Err(errors::invalid());
    }
    let (deadline, _admission) = admission(&webview, &state).await?;
    clipboard::run_paste(&state, deadline, project_id, client_id, state_vector, at).await
}
