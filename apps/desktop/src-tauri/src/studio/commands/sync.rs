use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::{State, WebviewWindow};

use super::{admission, call};
use crate::studio::{authority, host::errors, state::StudioState};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_sync_push(
    window: WebviewWindow,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    update: String,
    origin: Value,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&window, &state).await?;
    let (project, grant) =
        authority::project(&state, &project_id, Some(&client_id), deadline).await?;
    let origin = super::person_origin::person_origin(&grant.actor, &client_id, &origin)?;
    super::validate_update(&update)?;
    let value = call(
        &state,
        &project,
        "sync.push",
        json!({"projectId":project_id,"clientId":client_id,
        "update":update,"origin":origin}),
        deadline,
    )
    .await?;
    crate::studio::response_validation::history_result(&value, false)?;
    Ok(value)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_close(
    window: WebviewWindow,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
) -> Result<Value, ServiceError> {
    let (_deadline, _admission) = admission(&window, &state).await?;
    state.retire_client(&project_id, &client_id)?;
    Ok(json!({}))
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_viewport_report(
    window: WebviewWindow,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    page_id: String,
    rect: Value,
    obstacles: Option<Vec<Value>>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&window, &state).await?;
    let (project, _) = authority::project(&state, &project_id, Some(&client_id), deadline).await?;
    super::id(&page_id)?;
    let obstacles = super::viewport_input::validate(&rect, obstacles)?;
    let value = call(
        &state,
        &project,
        "viewport.report",
        json!({"projectId":project_id,"clientId":client_id,"pageId":page_id,"rect":rect,
            "obstacles":obstacles}),
        deadline,
    )
    .await?;
    crate::studio::response_validation::empty_result(&value)?;
    Ok(value)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_selection_report(
    window: WebviewWindow,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    node_ids: Vec<String>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&window, &state).await?;
    let (project, _) = authority::project(&state, &project_id, Some(&client_id), deadline).await?;
    if node_ids.len() > 1_000 || node_ids.iter().any(|id| super::id(id).is_err()) {
        return Err(errors::invalid());
    }
    let value = call(
        &state,
        &project,
        "selection.report",
        json!({"projectId":project_id,"clientId":client_id,"nodeIds":node_ids}),
        deadline,
    )
    .await?;
    crate::studio::response_validation::empty_result(&value)?;
    Ok(value)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_undo(
    window: WebviewWindow,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    state_vector: Option<String>,
) -> Result<Value, ServiceError> {
    history(
        &window,
        &state,
        project_id,
        client_id,
        state_vector,
        "undo.person",
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_redo(
    window: WebviewWindow,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    state_vector: Option<String>,
) -> Result<Value, ServiceError> {
    history(
        &window,
        &state,
        project_id,
        client_id,
        state_vector,
        "redo.person",
    )
    .await
}

async fn history(
    window: &WebviewWindow,
    state: &Arc<StudioState>,
    project_id: String,
    client_id: String,
    state_vector: Option<String>,
    operation: &str,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(window, state).await?;
    if let Some(vector) = &state_vector {
        super::validate_update(vector)?;
    }
    let (project, _) = authority::project(state, &project_id, Some(&client_id), deadline).await?;
    let mut args = json!({"projectId":project_id,"clientId":client_id});
    if let Some(vector) = state_vector {
        args["stateVector"] = Value::String(vector);
    }
    let value = call(state, &project, operation, args, deadline).await?;
    crate::studio::response_validation::history_result(&value, true)?;
    Ok(value)
}
