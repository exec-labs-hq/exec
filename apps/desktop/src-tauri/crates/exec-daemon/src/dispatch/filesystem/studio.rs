//! Native-only authorization for one owned Canvas worktree.

use std::path::Path;

use exec_domain::auth_session::AuthSessionPort;
use exec_domain::fs::ensure_registered_path;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::isolated;
use crate::dispatch::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct WorktreeArgs {
    thread_id: String,
    /// The conversation asking, when a tool call is: a worker in an isolated worktree is
    /// granted that worktree and never the chat's.
    #[serde(default)]
    conversation_id: Option<String>,
    /// An opening or reading caller accepts a view-only grant for an archived personal chat.
    #[serde(default)]
    allow_read_only: bool,
}

pub(super) fn authorize(
    services: &Services,
    context: &RequestContext,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: WorktreeArgs = decode(payload)?;
    if args.thread_id.trim().is_empty()
        || args.thread_id.len() > 128
        || args
            .conversation_id
            .as_ref()
            .is_some_and(|id| id.trim().is_empty() || id.len() > 128)
    {
        return Err(ServiceError::new(
            "invalid_request",
            "Choose a repository workspace.",
            false,
        ));
    }
    require_native(services, context)?;
    let lease = services
        .accounts
        .require(&context.principal.user_id)
        .map_err(|_| signed_out())?;
    let Some(thread) = services
        .store
        .active_repository_thread(&lease.user_id, &args.thread_id)
        .map_err(|_| ServiceError::internal())?
    else {
        // Not a project worktree: only the owner's active personal chat folder can be granted.
        let (folder, read_only) =
            super::studio_personal::readable(services, &lease.user_id, &args.thread_id)?
                .filter(|(_, read_only)| !read_only || args.allow_read_only)
                .ok_or_else(workspace_unavailable)?;
        services
            .accounts
            .validate(&lease)
            .map_err(|_| signed_out())?;
        require_native(services, context)?;
        let mut grant = serde_json::json!({
            "worktree_path": folder.path,
            "roots": [folder.path],
            "account_epoch": lease.epoch
        });
        if read_only {
            grant["access"] = serde_json::json!("read_only");
        }
        return to_json(&grant);
    };
    let registered = services
        .store
        .registered_roots(&lease.user_id)
        .map_err(|_| ServiceError::internal())?;
    let isolated = match args.conversation_id.as_deref() {
        Some(conversation) => isolated::resolve(services, &lease.user_id, conversation)?
            .filter(|isolated| isolated.thread_id == thread.id),
        None => None,
    };
    let (path, roots) = match isolated {
        Some(isolated) => (
            isolated.path,
            isolated
                .roots
                .iter()
                .map(|root| root.to_string_lossy().into_owned())
                .collect(),
        ),
        None => {
            let path = ensure_registered_path(Path::new(&thread.worktree_path), &registered)
                .map_err(|_| workspace_unavailable())?;
            (path, registered)
        }
    };
    if !path.is_dir() {
        return Err(workspace_unavailable());
    }
    services
        .accounts
        .validate(&lease)
        .map_err(|_| signed_out())?;
    require_native(services, context)?;
    to_json(&serde_json::json!({
        "worktree_path": path,
        "roots": roots,
        "account_epoch": lease.epoch
    }))
}

pub(super) fn require_native(
    services: &Services,
    context: &RequestContext,
) -> Result<(), ServiceError> {
    // Only a Shell channel supporting native sessions is bound here. Native
    // subscriber ids are transport-generated connection ids, never payloads.
    if services
        .session
        .principal_for(&context.subscriber_id)
        .as_ref()
        != Some(&context.principal)
    {
        return Err(signed_out());
    }
    Ok(())
}

pub(super) fn signed_out() -> ServiceError {
    ServiceError::new("signed_out", "Sign in to continue.", false)
}

pub(super) fn workspace_unavailable() -> ServiceError {
    ServiceError::new(
        "workspace_unavailable",
        "The active workspace folder is unavailable.",
        true,
    )
}
