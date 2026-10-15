//! Console entry points for paid generation. Both repeat native account and project
//! authority; the retained job, memory and purchase live in `studio::generation`.
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tauri::{State, WebviewWindow};

use super::admission;
use crate::studio::{
    authority,
    generation::{begin_and_spawn, catalog_for_picker, BeginInput, Capability, Start},
    state::StudioState,
};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_generate_image(
    window: WebviewWindow,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    request: Option<Value>,
    retry_of: Option<String>,
) -> Result<Value, ServiceError> {
    // Exactly one of `request` and `retry_of` (contracts 13.9).
    let start = Start::from_parts(request, retry_of)?;
    let (deadline, _admission) = admission(&window, &state).await?;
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
    window: WebviewWindow,
    state: State<'_, Arc<StudioState>>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&window, &state).await?;
    let epoch = state.auth.transition_epoch();
    catalog_for_picker(&state, epoch, deadline).await
}
