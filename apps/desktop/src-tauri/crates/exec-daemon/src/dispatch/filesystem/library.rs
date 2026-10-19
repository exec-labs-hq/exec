use exec_domain::fs::{library_root, list_library_files, list_library_generations};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ListArgs {
    repository_id: String,
    thread_id: Option<String>,
}

pub(super) fn list(
    services: &Services,
    context: &RequestContext,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ListArgs = decode(payload)?;
    let user = &context.principal.user_id;
    let root = library_root(
        &services.store,
        user,
        &args.repository_id,
        args.thread_id.as_deref(),
    )?;
    let files = list_library_files(&root)?;
    // A deleted/rebound project or worktree cannot publish a stale scan.
    let latest = library_root(
        &services.store,
        user,
        &args.repository_id,
        args.thread_id.as_deref(),
    )?;
    if latest != root {
        return Err(ServiceError::new(
            "workspace_unavailable",
            "This workspace folder changed. Try again.",
            true,
        ));
    }
    to_json(&files)
}

/// Saved and draft generated images for one owned checkout. Same-checkout chats share its draft root.
pub(super) fn generations(
    services: &Services,
    context: &RequestContext,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ListArgs = decode(payload)?;
    let user = &context.principal.user_id;
    let root = library_root(
        &services.store,
        user,
        &args.repository_id,
        args.thread_id.as_deref(),
    )?;
    let threads = services
        .store
        .repository_threads(user, &args.repository_id)
        .map_err(|_| ServiceError::internal())?;
    let owner = args.thread_id.as_deref().or_else(|| {
        threads
            .iter()
            .find(|thread| {
                std::path::Path::new(&thread.worktree_path)
                    .canonicalize()
                    .ok()
                    .as_ref()
                    == Some(&root)
            })
            .map(|thread| thread.id.as_str())
    });
    let images = list_library_generations(&root, owner);
    let latest = library_root(
        &services.store,
        user,
        &args.repository_id,
        args.thread_id.as_deref(),
    )?;
    if latest != root {
        return Err(ServiceError::new(
            "workspace_unavailable",
            "This workspace folder changed. Try again.",
            true,
        ));
    }
    to_json(&images)
}
