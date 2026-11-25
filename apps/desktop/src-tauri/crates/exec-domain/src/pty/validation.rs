//! Portable ownership and worktree validation for terminal creation.

use std::path::{Path, PathBuf};

use crate::fs::ensure_registered_path;
use crate::reliability::{ServiceError, SuggestedActionKind};
use crate::store::{Store, ThreadKind};

use super::pty_error;

pub(super) fn validate_thread_worktree(
    user_id: &str,
    thread_id: &str,
    cwd: Option<&str>,
    store: &Store,
) -> Result<PathBuf, ServiceError> {
    let thread = store
        .thread(user_id, thread_id)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(missing_thread)?;
    if thread.kind != ThreadKind::Repository || thread.state != "active" {
        return Err(missing_thread());
    }
    let roots = store
        .registered_roots(user_id)
        .map_err(|_| ServiceError::internal())?;
    let worktree = validate_cwd(&thread.worktree_path, &roots)?;
    let cwd = validate_cwd(cwd.unwrap_or(&thread.worktree_path), &roots)?;
    if !cwd.starts_with(&worktree) {
        return Err(pty_error(
            "terminal_cwd_not_allowed",
            "This terminal can only start inside the active workspace.",
            false,
        ));
    }
    Ok(cwd)
}

fn validate_cwd(cwd: &str, roots: &[String]) -> Result<PathBuf, ServiceError> {
    if cwd.trim().is_empty() {
        return Err(pty_error(
            "terminal_cwd_missing",
            "Select a repository or thread before opening a terminal.",
            false,
        ));
    }
    let path = Path::new(cwd);
    let canonical = ensure_registered_path(path, roots).map_err(|_| {
        pty_error(
            "terminal_cwd_not_allowed",
            "This terminal can only start inside a registered repository or worktree.",
            false,
        )
        .with_action(SuggestedActionKind::RevealPath, "Reveal repository")
    })?;
    if !canonical.is_dir() {
        return Err(pty_error(
            "terminal_cwd_unavailable",
            "The terminal folder is unavailable. Check that the repository still exists.",
            true,
        ));
    }
    Ok(canonical)
}

fn missing_thread() -> ServiceError {
    pty_error(
        "terminal_thread_missing",
        "Select an available thread before opening a terminal.",
        false,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_empty_cwd() {
        let error = validate_cwd("", &[]).unwrap_err();
        assert_eq!(error.code, "terminal_cwd_missing");
    }
}
