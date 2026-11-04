use crate::studio::{authority::Grant, file_io, host::errors};
use exec_domain::reliability::ServiceError;
use std::path::PathBuf;

/// Read-only Host working folders stay outside the archived chat. Opening another client never
/// deletes a live session's files. The Host ignores recovery cache and never saves read-only content.
pub(super) fn scratch(grant: &Grant, parts: &[&str]) -> Result<PathBuf, ServiceError> {
    exec_domain::fs::ensure_registered_path(&grant.worktree, &grant.roots)
        .map_err(|_| errors::unavailable())?;
    let mut path = exec_domain::paths::drafts_path_for_task_scope(&grant.worktree)
        .ok_or_else(errors::unavailable)?
        .join(".readonly");
    for part in parts {
        path.push(part);
    }
    file_io::directory(&path, true)
}
