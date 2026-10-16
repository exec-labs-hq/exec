use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::admission;
use crate::studio::{authority, state::StudioState};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_file_operation_result(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    operation_token: String,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let operation = state
        .file_operations
        .get(&operation_token, state.auth.transition_epoch())?;
    let grant = authority::authorize(&state, &operation.grant.thread_id, deadline).await?;
    authority::same_grant(&operation.grant, &grant)?;
    let status = serde_json::to_value(operation.status()?)
        .map_err(|_| crate::studio::host::errors::unavailable())?;
    state.require_epoch(grant.local_epoch)?;
    Ok(status)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_file_operation_cancel(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    operation_token: String,
) -> Result<Value, ServiceError> {
    let (_deadline, _admission) = admission(&webview, &state).await?;
    let operation = state
        .file_operations
        .get(&operation_token, state.auth.transition_epoch())?;
    // Revocation grants no filesystem authority and stays available after project deletion.
    operation.cancel();
    Ok(json!({}))
}
