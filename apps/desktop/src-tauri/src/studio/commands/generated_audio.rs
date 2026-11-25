//! Console commands for browsing reusable Editor audio and copying it into the current video.
use std::{sync::Arc, time::Duration};

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::{admission, call_checked};
use crate::{
    studio::{
        authority, files, generated_audio,
        host::errors,
        response_validation,
        state::{Project, StudioState},
        video::commands::media::remember_and_derive_audio,
    },
    ui_webview::CallerWebview,
};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_generated_audio_list(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    cursor: Option<String>,
) -> Result<generated_audio::AudioPage, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (project, grant) =
        authority::project_readable(&state, &project_id, Some(&client_id), deadline).await?;
    require_editor(&project)?;
    let scope = generated_audio::scope(&state, &grant)?;
    let page = state
        .blocking(deadline, Duration::from_secs(5), move || {
            generated_audio::list(&scope, cursor.as_deref())
        })
        .await?;
    state.require_epoch(grant.local_epoch)?;
    Ok(page)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_generated_audio_import(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    client_id: String,
    asset_id: String,
) -> Result<Value, ServiceError> {
    if !generated_audio::valid_id(&asset_id) {
        return Err(errors::invalid());
    }
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (project, grant) =
        authority::project(&state, &project_id, Some(&client_id), deadline).await?;
    require_editor(&project)?;
    let scope = generated_audio::scope(&state, &grant)?;
    let _lease = state.host.owned_lease();
    let owner = state.inner().clone();
    let destination = project.clone();
    let client = client_id.clone();
    let media = state
        .blocking(deadline, Duration::from_secs(30), move || {
            if files::project(&grant, destination.root, &destination.slug)? != destination.directory
            {
                return Err(errors::unavailable());
            }
            generated_audio::import(&scope, &asset_id, &destination.directory, || {
                deadline.remaining(Duration::from_secs(30))?;
                check_client(&owner, &destination, &client)
            })
        })
        .await?;

    let mut args = serde_json::to_value(&media).map_err(|_| errors::unavailable())?;
    args["projectId"] = json!(project.id);
    let reply = call_checked(
        &state,
        &project,
        "media.register",
        args,
        deadline,
        |_| async { check_client(&state, &project, &client_id) },
    )
    .await
    .map_err(|failure| failure.error)?;
    response_validation::empty_result(&reply)?;
    let result = json!({ "hash": media.hash, "ext": media.ext, "durationMs": media.duration_ms });
    remember_and_derive_audio(&state, &project, media)?;
    Ok(result)
}

fn require_editor(project: &Project) -> Result<(), ServiceError> {
    if !project.root.is_editor() {
        return Err(errors::invalid());
    }
    Ok(())
}

fn check_client(
    state: &StudioState,
    project: &Arc<Project>,
    client: &str,
) -> Result<(), ServiceError> {
    let current = state.project(&project.id, Some(client))?;
    if !Arc::ptr_eq(&current, project) {
        return Err(errors::unavailable());
    }
    Ok(())
}
