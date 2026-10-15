//! Native-only authorization for one owned Canvas worktree.

use std::path::Path;

use exec_domain::auth_session::AuthSessionPort;
use exec_domain::fs::ensure_registered_path;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use crate::dispatch::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct WorktreeArgs {
    thread_id: String,
}

pub(super) fn authorize(
    services: &Services,
    context: &RequestContext,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: WorktreeArgs = decode(payload)?;
    if args.thread_id.trim().is_empty() || args.thread_id.len() > 128 {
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
    let thread = services
        .store
        .active_repository_thread(&lease.user_id, &args.thread_id)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(workspace_unavailable)?;
    let roots = services
        .store
        .registered_roots(&lease.user_id)
        .map_err(|_| ServiceError::internal())?;
    let path = ensure_registered_path(Path::new(&thread.worktree_path), &roots)
        .map_err(|_| workspace_unavailable())?;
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
    if context.delegated_actor.is_some()
        || services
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
