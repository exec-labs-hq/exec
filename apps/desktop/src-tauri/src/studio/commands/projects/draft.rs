//! Publishing and discarding an unsaved canvas (contracts 11.11). Both run on a closed canvas: the renderer
//! has closed it, and native waits for the closing clients to be confirmed, has the host forget
//! the project, and releases its registry entry BEFORE any folder moves, so nothing can write to a path
//! that no longer exists.
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::super::admission;
use crate::studio::{
    authority,
    deadline::Deadline,
    files,
    host::errors,
    manifest,
    state::{Project, StudioState},
};

/// Closing clients are confirmed by a background worker, so a close can finish a moment before the project
/// reads as idle. This is the whole wait.
const IDLE_WAIT: Duration = Duration::from_secs(8);
const IDLE_POLL: Duration = Duration::from_millis(50);

/// Blocks until nobody holds the project, then unloads it and releases the registry.
/// Saving flushes; explicitly discarding only awaits writers already running.
/// `busy` if it is still in use after the wait.
async fn release_closed(
    state: &Arc<StudioState>,
    grant: &authority::Grant,
    project_id: &str,
    deadline: Deadline,
    discard_directory: Option<PathBuf>,
    require_empty: bool,
) -> Result<(), ServiceError> {
    let until = Instant::now() + deadline.remaining(IDLE_WAIT)?;
    loop {
        let idle = state
            .projects
            .lock()
            .map_err(|_| errors::unavailable())?
            .get(project_id)
            .is_none_or(|project| project.idle());
        if idle {
            break;
        }
        if Instant::now() >= until {
            return Err(errors::busy());
        }
        tokio::time::sleep(IDLE_POLL).await;
    }
    let mut args = unload_args(project_id, discard_directory.as_deref());
    if require_empty {
        args["requireEmpty"] = json!(true);
    }
    state
        .host
        .call(grant.local_epoch, "project.unload", args, deadline)
        .await?;
    state.release_idle(project_id)
}

fn unload_args(project_id: &str, discard_directory: Option<&Path>) -> Value {
    match discard_directory {
        Some(directory) => {
            json!({"projectId": project_id, "discard": true, "projectDir":directory})
        }
        None => json!({"projectId": project_id, "discard": false}),
    }
}

fn registered_draft(
    project: &Project,
    grant: &authority::Grant,
    slug: &str,
) -> Result<(), ServiceError> {
    authority::same_grant(&project.grant, grant)?;
    if project.root != files::Root::Drafts || project.slug != slug {
        return Err(errors::invalid());
    }
    Ok(())
}

/// No-save teardown is permitted only for this exact draft, never for a supplied saved-project id.
async fn owns_discard(
    state: &Arc<StudioState>,
    grant: &authority::Grant,
    project_id: &str,
    slug: &str,
    deadline: Deadline,
) -> Result<Option<PathBuf>, ServiceError> {
    let registered = state
        .projects
        .lock()
        .map_err(|_| errors::unavailable())?
        .get(project_id)
        .cloned();
    if let Some(project) = registered {
        registered_draft(&project, grant, slug)?;
        return Ok(Some(project.directory.clone()));
    }
    let (grant, id, slug) = (grant.clone(), project_id.to_owned(), slug.to_owned());
    state
        .blocking(
            deadline,
            Duration::from_secs(42),
            move || match files::project(&grant, files::Root::Drafts, &slug) {
                Ok(directory) => Ok((manifest::read(&directory)?.id == id).then_some(directory)),
                Err(error) if error.code == files::project_missing().code => Ok(None),
                Err(error) => Err(error),
            },
        )
        .await
}

async fn authorized(
    state: &Arc<StudioState>,
    thread_id: &str,
    deadline: Deadline,
) -> Result<authority::Grant, ServiceError> {
    authority::authorize(state, thread_id, deadline).await
}

/// Re-verifies the grant after a filesystem effect, like create.
async fn still_authorized(
    state: &Arc<StudioState>,
    grant: &authority::Grant,
    deadline: Deadline,
) -> Result<(), ServiceError> {
    let current = authority::authorize(state, &grant.thread_id, deadline).await?;
    authority::same_grant(grant, &current)?;
    state.require_epoch(grant.local_epoch)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_publish_draft(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    project_id: String,
    slug: String,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let grant = authorized(&state, &thread_id, deadline).await?;
    // Seal new native opens while existing editor and per-call agent clients retire.
    // Client retirement does not acquire this mutex.
    let _opening = tokio::time::timeout(deadline.remaining(IDLE_WAIT)?, state.opening.lock())
        .await
        .map_err(|_| errors::busy())?;
    let project = state
        .projects
        .lock()
        .map_err(|_| errors::unavailable())?
        .get(&project_id)
        .cloned();
    if let Some(project) = project {
        registered_draft(&project, &grant, &slug)?;
    }
    release_closed(&state, &grant, &project_id, deadline, None, false).await?;
    still_authorized(&state, &grant, deadline).await?;
    let checked = grant.clone();
    let (draft, id) = (slug.clone(), project_id.clone());
    let published = state
        .blocking(deadline, Duration::from_secs(42), move || {
            let published = files::publish_draft(&checked, &draft, &id)?;
            // The folder now answers to its saved name and still holds the same canvas.
            let directory = files::project(&checked, files::Root::Saved, &published)?;
            if manifest::read(&directory)?.id != id {
                return Err(errors::unavailable());
            }
            Ok(published)
        })
        .await?;
    still_authorized(&state, &grant, deadline).await?;
    crate::studio::events::publish_catalog_change(&state.app, &grant.thread_id);
    Ok(json!({"slug": &published, "dirLabel": files::dir_label(files::Root::Saved, &published)}))
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_discard_draft(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    project_id: String,
    slug: String,
    only_if_empty: Option<bool>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let grant = authorized(&state, &thread_id, deadline).await?;
    // Seal new native opens while existing editor and per-call agent clients retire.
    // Client retirement does not acquire this mutex.
    let _opening = tokio::time::timeout(deadline.remaining(IDLE_WAIT)?, state.opening.lock())
        .await
        .map_err(|_| errors::busy())?;
    let only_if_empty = only_if_empty.unwrap_or(false);
    let mut proved_empty = false;
    if let Some(directory) = owns_discard(&state, &grant, &project_id, &slug, deadline).await? {
        if only_if_empty {
            // Studio can retain an idle project after native evicts its registry row.
            // Ask the exact live host about this physical directory before using a disk proof.
            if let Some(before) = state
                .host
                .capture_current()
                .filter(|host| !host.has_exited())
            {
                if !before.is_ready() {
                    return Err(errors::busy());
                }
                match release_closed(&state, &grant, &project_id, deadline, Some(directory), true)
                    .await
                {
                    Ok(()) => {
                        proved_empty = state
                            .host
                            .current_connection(grant.local_epoch, before.generation)
                            .is_some_and(|current| Arc::ptr_eq(&current, &before));
                    }
                    Err(error) if error.code == "not_found" => {
                        state.release_idle(&project_id)?;
                    }
                    Err(error) => return Err(error),
                }
            } else {
                // An old generation may still own a client while it retires. Never remove its files.
                if state
                    .projects
                    .lock()
                    .map_err(|_| errors::unavailable())?
                    .get(&project_id)
                    .is_some_and(|project| !project.idle())
                {
                    return Err(errors::busy());
                }
            }
        } else {
            release_closed(
                &state,
                &grant,
                &project_id,
                deadline,
                Some(directory),
                false,
            )
            .await?;
        }
    }
    still_authorized(&state, &grant, deadline).await?;
    state
        .blocking(deadline, Duration::from_secs(42), move || {
            if only_if_empty && !proved_empty {
                files::require_empty_canvas(&grant, &slug, &project_id)?;
            }
            files::discard_draft(&grant, &slug, &project_id)
        })
        .await?;
    Ok(json!({}))
}

#[cfg(test)]
mod tests {
    use super::{registered_draft, unload_args};
    use crate::studio::{files::Root, test_project::project};
    use serde_json::json;

    #[test]
    fn draft_unload_mode_preserves_save_and_selects_explicit_discard() {
        assert_eq!(
            unload_args("cp_draft", None),
            json!({"projectId":"cp_draft","discard":false})
        );
        assert_eq!(
            unload_args("cp_draft", Some(std::path::Path::new("/owned/draft"))),
            json!({"projectId":"cp_draft","discard":true,"projectDir":"/owned/draft"})
        );
    }

    #[test]
    fn discard_cannot_forget_a_saved_project_or_another_draft() {
        let mut owned = project(std::env::temp_dir(), 1);
        let saved = std::sync::Arc::get_mut(&mut owned).unwrap();
        let grant = saved.grant.clone();
        let slug = saved.slug.clone();
        assert!(registered_draft(saved, &grant, &slug).is_err());
        saved.root = Root::Drafts;
        assert!(registered_draft(saved, &grant, &slug).is_ok());
        assert!(registered_draft(saved, &grant, "different-draft").is_err());
        let mut foreign = grant;
        foreign.thread_id = "another-thread".into();
        assert!(registered_draft(saved, &foreign, &slug).is_err());
    }
}
