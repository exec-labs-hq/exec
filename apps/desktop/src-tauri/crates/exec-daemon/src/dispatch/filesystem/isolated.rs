//! The isolated worktree a swarm worker's file tools are routed to.
//!
//! A worker that races in its own worktree must never read or write the chat's.
//! The ledger says which worktree is the worker's, and this checks that it is still
//! a folder under the daemon's own `.rsi` directory before any tool is pointed at it.

use std::path::PathBuf;

use exec_domain::paths::{drafts_path_for_worktree, RSI_DIR};
use exec_domain::reliability::ServiceError;

use crate::services::Services;

pub(super) struct Isolated {
    pub(super) thread_id: String,
    pub(super) path: PathBuf,
    /// The worktree, and its unsaved drafts when they exist.
    pub(super) roots: Vec<PathBuf>,
}

/// The isolated worktree the agent behind `conversation_id` works in, if it works in one.
pub(super) fn resolve(
    services: &Services,
    user_id: &str,
    conversation_id: &str,
) -> Result<Option<Isolated>, ServiceError> {
    let Some(workspace) = services
        .store
        .orchestration_isolated_workspace(user_id, conversation_id)
        .map_err(|_| ServiceError::internal())?
    else {
        return Ok(None);
    };
    let raw_path = PathBuf::from(workspace.path);
    let path = raw_path
        .canonicalize()
        .map_err(|_| ServiceError::internal())?;
    let in_rsi = services
        .visible_roots
        .worktrees
        .join(RSI_DIR)
        .canonicalize()
        .is_ok_and(|base| path.starts_with(base));
    let in_sandbox = services.sandbox.is_scratch_workspace(&raw_path)
        && services.sandbox.is_scratch_workspace(&path)
        && raw_path == path;
    if !(in_rsi || in_sandbox) || !path.is_dir() {
        return Err(ServiceError::internal());
    }
    let mut roots = vec![path.clone()];
    roots.extend(
        drafts_path_for_worktree(&path)
            .and_then(|drafts| drafts.canonicalize().ok())
            .filter(|drafts| drafts.is_dir()),
    );
    Ok(Some(Isolated {
        thread_id: workspace.thread_id,
        path,
        roots,
    }))
}
