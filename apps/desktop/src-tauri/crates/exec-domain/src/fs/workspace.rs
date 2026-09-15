use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::reliability::ServiceError;
use crate::store::{Store, ThreadKind};

use super::{ensure_registered_path, fs_error};

pub fn workspace_worktree(
    store: &Arc<Store>,
    user_id: &str,
    thread_id: &str,
) -> Result<PathBuf, ServiceError> {
    let thread = store
        .thread(user_id, thread_id)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(|| {
            ServiceError::new(
                "workspace_unavailable",
                "The active workspace is unavailable.",
                true,
            )
        })?;
    if thread.kind != ThreadKind::Repository {
        return Err(ServiceError::new(
            "workspace_unavailable",
            "Open a repository workspace before managing files.",
            false,
        ));
    }
    let roots = store
        .registered_roots(user_id)
        .map_err(|_| ServiceError::internal())?;
    ensure_registered_path(Path::new(&thread.worktree_path), &roots)
        .map_err(|_| fs_error("The active workspace folder is unavailable."))
}

fn workspace_path_has_git_metadata(path: &Path, worktree: &Path) -> bool {
    path.strip_prefix(worktree)
        .ok()
        .is_some_and(|relative| relative.components().any(|part| part.as_os_str() == ".git"))
}

pub fn workspace_entry_path(worktree: &Path, requested: &Path) -> Result<PathBuf, ServiceError> {
    if requested
        .symlink_metadata()
        .map_err(|_| fs_error("The file is no longer available."))?
        .file_type()
        .is_symlink()
    {
        return Err(ServiceError::new(
            "invalid_file",
            "Choose a file or folder from the workspace.",
            false,
        ));
    }
    let path = requested
        .canonicalize()
        .map_err(|_| fs_error("The file is no longer available."))?;
    if path == worktree
        || !path.starts_with(worktree)
        || workspace_path_has_git_metadata(&path, worktree)
    {
        return Err(ServiceError::new(
            "invalid_path",
            "Choose a file inside the active workspace.",
            false,
        ));
    }
    let metadata = path
        .symlink_metadata()
        .map_err(|_| fs_error("The file is no longer available."))?;
    if !metadata.is_file() && !metadata.is_dir() {
        return Err(ServiceError::new(
            "invalid_file",
            "Choose a file or folder from the workspace.",
            false,
        ));
    }
    Ok(path)
}

pub fn workspace_directory_path(
    worktree: &Path,
    requested: &Path,
) -> Result<PathBuf, ServiceError> {
    if requested
        .symlink_metadata()
        .map_err(|_| fs_error("The folder is no longer available."))?
        .file_type()
        .is_symlink()
    {
        return Err(ServiceError::new(
            "invalid_path",
            "Choose a folder inside the active workspace.",
            false,
        ));
    }
    let path = requested
        .canonicalize()
        .map_err(|_| fs_error("The folder is no longer available."))?;
    if !path.starts_with(worktree)
        || workspace_path_has_git_metadata(&path, worktree)
        || !path.is_dir()
    {
        return Err(ServiceError::new(
            "invalid_path",
            "Choose a folder inside the active workspace.",
            false,
        ));
    }
    Ok(path)
}
