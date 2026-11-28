//! Console entry point for saving a portable editor project folder.
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tauri::State;

use crate::studio::{
    authority,
    commands::admission_with_deadline,
    state::StudioState,
    video::project_package::{save, PackageRequest},
};
use crate::ui_webview::CallerWebview;

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_video_package(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    folder: Option<String>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) =
        admission_with_deadline(&webview, &state, Duration::from_secs(42)).await?;
    let (project, _) =
        authority::project_readable(&state, &project_id, Some(&client_id), deadline).await?;
    save(
        &state,
        PackageRequest {
            project,
            client_id,
            caller_actor: None,
            folder,
            deadline,
        },
        |_| async { Ok(()) },
    )
    .await
}
