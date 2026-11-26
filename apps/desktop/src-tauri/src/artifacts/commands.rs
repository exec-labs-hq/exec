//! Tauri IPC commands for the Artifacts workspace tab.
//!
//! Every command follows one shape (admit, authorize the thread, run blocking file work),
//! which `run` implements once so the commands cannot drift apart.
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde::Serialize;
use tauri::State;

use super::duplicate::duplicate_artifact;
use super::events::{emit_renamed, emit_updated, ArtifactIdent};
use super::files::{unavailable, ArtifactGrant, Root};
use super::manifest::ArtifactVersionRecord;
use super::model::{ArtifactFile, ArtifactRef, ArtifactRow};
use super::operations::{
    artifact_row, create_artifact, discard_draft, discard_empty_draft, list_artifacts,
    publish_draft, read_files, rename_artifact, restore_version, source_dir,
};
use super::recent::changed_since;
use super::state::ArtifactState;

#[path = "commands_open.rs"]
mod open;
pub(crate) use open::*;

mod work;

type Shared<'a> = State<'a, Arc<ArtifactState>>;

/// The inspector shows one file; it may be as large as any artifact file.
const INSPECTOR_READ_BYTES: usize = super::files::MAX_FILE_BYTES;

async fn run<T: Send + 'static>(
    state: &ArtifactState,
    thread_id: &str,
    job: impl FnOnce(ArtifactGrant) -> Result<T, ServiceError> + Send + 'static,
) -> Result<T, ServiceError> {
    run_as(state, thread_id, false, job).await
}

/// For commands that only read or show: an archived personal chat is served with a view-only grant.
async fn run_read<T: Send + 'static>(
    state: &ArtifactState,
    thread_id: &str,
    job: impl FnOnce(ArtifactGrant) -> Result<T, ServiceError> + Send + 'static,
) -> Result<T, ServiceError> {
    run_as(state, thread_id, true, job).await
}

async fn run_as<T: Send + 'static>(
    state: &ArtifactState,
    thread_id: &str,
    readable: bool,
    job: impl FnOnce(ArtifactGrant) -> Result<T, ServiceError> + Send + 'static,
) -> Result<T, ServiceError> {
    let epoch = state.auth.transition_epoch();
    let permit = state.admit().await?;
    let grant = if readable {
        state.authorize_thread_readable(thread_id).await?
    } else {
        state.authorize_thread(thread_id).await?
    };
    work::run(state.auth.clone(), epoch, move || {
        let _permit = permit;
        job(grant)
    })
    .await
}

#[derive(Serialize)]
pub(crate) struct ListResponse {
    artifacts: Vec<ArtifactRow>,
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_create(
    state: Shared<'_>,
    thread_id: String,
    title: String,
    draft: Option<bool>,
) -> Result<ArtifactRef, ServiceError> {
    let root = Root::from_draft_flag(draft);
    run(&state, &thread_id, move |grant| {
        create_artifact(&grant, root, &title)
    })
    .await
    .inspect_err(|error| {
        tracing::warn!(
            target: "artifact-create",
            code = %error.code,
            retryable = error.retryable,
            "artifact creation failed"
        );
    })
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_list(
    state: Shared<'_>,
    thread_id: String,
    draft: Option<bool>,
) -> Result<ListResponse, ServiceError> {
    let root = Root::from_draft_flag(draft);
    let artifacts = run_read(&state, &thread_id, move |grant| {
        list_artifacts(&grant, root)
    })
    .await?;
    Ok(ListResponse { artifacts })
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_read_file(
    state: Shared<'_>,
    thread_id: String,
    slug: String,
    path: String,
    draft: Option<bool>,
    version_id: Option<String>,
) -> Result<ArtifactFile, ServiceError> {
    let root = Root::from_draft_flag(draft);
    run_read(&state, &thread_id, move |grant| {
        read_files(
            &grant,
            root,
            &slug,
            version_id.as_deref(),
            &[path],
            INSPECTOR_READ_BYTES,
        )?
        .pop()
        .ok_or_else(unavailable)
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_rename(
    state: Shared<'_>,
    thread_id: String,
    slug: String,
    title: String,
    draft: Option<bool>,
) -> Result<ArtifactRef, ServiceError> {
    let root = Root::from_draft_flag(draft);
    let renamed = run(&state, &thread_id, move |grant| {
        rename_artifact(&grant, root, &slug, &title)
    })
    .await?;
    emit_renamed(&state.app, &thread_id, &renamed);
    Ok(renamed)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_publish_draft(
    state: Shared<'_>,
    thread_id: String,
    slug: String,
    title: Option<String>,
) -> Result<ArtifactRef, ServiceError> {
    run(&state, &thread_id, move |grant| {
        publish_draft(&grant, &slug, title.as_deref())
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_discard_draft(
    state: Shared<'_>,
    thread_id: String,
    slug: String,
    only_if_empty: Option<bool>,
) -> Result<(), ServiceError> {
    run(&state, &thread_id, move |grant| {
        if only_if_empty == Some(true) {
            discard_empty_draft(&grant, &slug)
        } else {
            discard_draft(&grant, &slug)
        }
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_restore(
    state: Shared<'_>,
    thread_id: String,
    slug: String,
    version_id: String,
    draft: Option<bool>,
) -> Result<ArtifactVersionRecord, ServiceError> {
    let root = Root::from_draft_flag(draft);
    let (record, ident) = run(&state, &thread_id, move |grant| {
        let record = restore_version(&grant, root, &slug, &version_id)?;
        let row = artifact_row(&grant, root, &slug)?;
        let ident = ArtifactIdent {
            artifact_id: row.artifact_id.ok_or_else(unavailable)?,
            slug,
            draft: root.is_draft(),
        };
        Ok((record, ident))
    })
    .await?;
    // Other views of this artifact (a second tab, the agent's side) refresh the same way as for an agent write.
    emit_updated(&state.app, &thread_id, &ident, &record.id);
    Ok(record)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_copy_path(
    state: Shared<'_>,
    thread_id: String,
    slug: String,
    draft: Option<bool>,
) -> Result<String, ServiceError> {
    let root = Root::from_draft_flag(draft);
    run_read(&state, &thread_id, move |grant| {
        let dir = source_dir(&grant, root, &slug, None)?;
        Ok(dir.to_string_lossy().into_owned())
    })
    .await
}

/// Artifacts written to since `since` (unix seconds), saved and draft alike.
#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_changed_since(
    state: Shared<'_>,
    thread_id: String,
    since: i64,
) -> Result<ListResponse, ServiceError> {
    let artifacts = run_read(&state, &thread_id, move |grant| {
        changed_since(&grant, since)
    })
    .await?;
    Ok(ListResponse { artifacts })
}

/// Creates a draft copy of the artifact; the original is not touched.
#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_duplicate(
    state: Shared<'_>,
    thread_id: String,
    slug: String,
    draft: Option<bool>,
) -> Result<ArtifactRef, ServiceError> {
    let root = Root::from_draft_flag(draft);
    run(&state, &thread_id, move |grant| {
        duplicate_artifact(&grant, root, &slug)
    })
    .await
}

/// Shows the artifact's folder in Finder. The path never reaches the UI.
#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn artifact_project_reveal(
    state: Shared<'_>,
    thread_id: String,
    slug: String,
    draft: Option<bool>,
) -> Result<(), ServiceError> {
    let root = Root::from_draft_flag(draft);
    run_read(&state, &thread_id, move |grant| {
        let dir = source_dir(&grant, root, &slug, None)?;
        tauri_plugin_opener::reveal_item_in_dir(&dir).map_err(|_| unavailable())
    })
    .await
}
