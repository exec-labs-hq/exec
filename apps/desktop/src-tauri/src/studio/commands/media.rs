//! Native file selection grants paths only to a retained finite operation.
use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::ipc::Request;
use tauri::State;

use super::admission;
use crate::studio::{
    authority,
    deadline::Deadline,
    file_dialogs::ImageDialog,
    file_job::FileJob,
    file_operations::Kind,
    files::Root,
    host::errors,
    import_job::{self, Target},
    state::StudioState,
};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_media_import(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let super::media_input::MediaImportArgs {
        project_id,
        client_id,
        source,
        destination,
        drop_token,
        at,
        replace,
        fill_node_id,
    } = super::media_input::decode(request.body())?;
    let target = super::media_input::validate(
        &source,
        drop_token.as_deref(),
        at.as_ref(),
        replace.as_ref(),
        fill_node_id.as_deref(),
        matches!(
            destination,
            Some(super::media_input::ImportDestination::Timeline)
        ),
    )?;
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (project, grant) =
        authority::project(&state, &project_id, Some(&client_id), deadline).await?;
    check_import_surface(&target, project.root)?;
    let host_lease = state.host.owned_lease();
    let generation = project
        .generation
        .load(std::sync::atomic::Ordering::Acquire);
    let connection = state
        .host
        .current_connection(grant.local_epoch, generation)
        .ok_or_else(errors::unavailable)?;
    let operation = state.file_operations.start(
        project_id,
        Some(client_id),
        &grant,
        Kind::Import,
        source == "dialog",
    )?;
    let token = operation.token.clone();
    let paths = if source == "drop" {
        match state.drops.take(
            drop_token.as_deref().ok_or_else(errors::invalid)?,
            grant.local_epoch,
        ) {
            Ok(paths) => Some(paths),
            Err(error) => {
                operation.finish(Err(error.clone()));
                return Err(error);
            }
        }
    } else {
        None
    };
    let selected = if source == "dialog" {
        let dialog_mode = match &target {
            Target::Replace(_) => ImageDialog::Replace,
            Target::Fill { .. } => ImageDialog::Fill,
            Target::Place { .. } => ImageDialog::Import,
            Target::Timeline => ImageDialog::ImportTimeline,
        };
        Some(crate::studio::file_dialogs::pick_images(
            &state.app,
            operation.clone(),
            dialog_mode,
        ))
    } else {
        None
    };
    let owner = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        let result = async {
            let paths = match selected {
                Some(selection) => {
                    Some(crate::studio::file_dialogs::selection(selection, &operation).await?)
                }
                None => paths,
            };
            let job = Arc::new(FileJob {
                state: owner,
                project,
                operation: operation.clone(),
                connection,
                deadline: Deadline::command(),
                _lease: host_lease,
            });
            import_job::import(job, paths, target).await
        }
        .await;
        operation.finish_with_details(result.map_err(Into::into));
    });
    Ok(json!({"state":"pending","operationToken":token}))
}

fn check_import_surface(target: &Target, root: Root) -> Result<(), ServiceError> {
    if matches!(target, Target::Timeline) != root.is_editor() {
        return Err(errors::invalid());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_target_matches_the_admitted_project_surface() {
        for root in [Root::Saved, Root::Drafts] {
            assert!(check_import_surface(&Target::Place { at: None }, root).is_ok());
            assert!(check_import_surface(&Target::Timeline, root).is_err());
        }
        for root in [Root::EditorSaved, Root::EditorDrafts] {
            assert!(check_import_surface(&Target::Timeline, root).is_ok());
            assert!(check_import_surface(&Target::Place { at: None }, root).is_err());
        }
    }
}
