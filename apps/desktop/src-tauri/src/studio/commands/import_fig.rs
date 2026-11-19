//! A selected `.fig` is granted only to a retained finite operation, as an image import's files are.
use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::admission;
use crate::studio::{
    authority, clipboard, deadline::Deadline, file_dialogs, file_job::FileJob,
    file_operations::Kind, host::errors, state::StudioState,
};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_import_fig(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (project, grant) =
        authority::project(&state, &project_id, Some(&client_id), deadline).await?;
    let host_lease = state.host.owned_lease();
    let generation = project
        .generation
        .load(std::sync::atomic::Ordering::Acquire);
    let connection = state
        .host
        .current_connection(grant.local_epoch, generation)
        .ok_or_else(errors::unavailable)?;
    let operation =
        state
            .file_operations
            .start(project_id, Some(client_id), &grant, Kind::Import, true)?;
    let token = operation.token.clone();
    let selected = file_dialogs::pick_fig(&state.app, operation.clone());
    let owner = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        let result = async {
            let paths = file_dialogs::selection(selected, &operation).await?;
            let path = match <[_; 1]>::try_from(paths) {
                Ok([path]) => path,
                Err(_) => return Err(errors::invalid()),
            };
            let job = Arc::new(FileJob {
                state: owner,
                project,
                operation: operation.clone(),
                connection,
                deadline: Deadline::command(),
                _lease: host_lease,
            });
            clipboard::run_import_fig(job, path).await
        }
        .await;
        operation.finish(result);
    });
    Ok(json!({"state":"pending","operationToken":token}))
}
