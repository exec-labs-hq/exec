//! Console entry points for paid generation. Both repeat native account and project
//! authority; the retained job, memory and purchase live in `studio::generation`.
use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::admission;
use crate::studio::{
    authority,
    generation::{
        begin_and_spawn, catalog_for_picker_refresh, device_default, BeginInput, Capability, Start,
    },
    state::StudioState,
};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_generate_image(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    request: Option<Value>,
    retry_of: Option<String>,
) -> Result<Value, ServiceError> {
    // Exactly one of `request` and `retry_of` (contracts 13.9).
    let start = Start::from_parts(request, retry_of)?;
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (project, grant) =
        authority::project(&state, &project_id, Some(&client_id), deadline).await?;
    begin_and_spawn(
        &state,
        BeginInput {
            project,
            grant,
            capability: Capability::Person { client_id },
            start,
            recheck: None,
            deadline,
        },
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_image_models(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    refresh: Option<bool>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let epoch = state.auth.transition_epoch();
    catalog_for_picker_refresh(&state, epoch, deadline, refresh.unwrap_or(false)).await
}

/// This device's default image model for new canvases: `{model}`, null when none is chosen.
#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_image_default(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
) -> Result<Value, ServiceError> {
    let (_deadline, _admission) = admission(&webview, &state).await?;
    let model = device_default::directory(&state).and_then(|dir| device_default::read(&dir));
    Ok(json!({ "model": model }))
}

/// Saves a model the catalog offers, or clears the choice with null; replies with what is now saved.
#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_image_default_set(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    model: Option<String>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let epoch = state.auth.transition_epoch();
    let model = device_default::set(&state, model, epoch, deadline).await?;
    Ok(json!({ "model": model }))
}
