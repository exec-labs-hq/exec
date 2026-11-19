use std::path::{Path, PathBuf};

use crate::reliability::ServiceError;

use super::workspace_lock::WriteOwner;
use super::workspace_process::{at_deadline, deadline, invalid_input, run};
use super::workspace_repository::{
    directory, folder_revision, folder_revision_for, inspect_root, WorkspaceRoot,
};
use super::workspace_status::changed;

pub(super) async fn initialize(root: &Path, expected: Option<String>) -> Result<(), ServiceError> {
    let root = directory(root).await?;
    let owner = WriteOwner::acquire(root.clone()).await?;
    tokio::spawn(at_deadline(deadline(), async move {
        let result = initialize_admitted(&root, expected).await;
        if result
            .as_ref()
            .err()
            .is_some_and(|error| error.code == "git_outcome_unknown")
        {
            std::mem::forget(owner);
        }
        result
    }))
    .await
    .map_err(|_| ServiceError::internal())?
}

async fn initialize_admitted(root: &Path, expected: Option<String>) -> Result<(), ServiceError> {
    if !matches!(inspect_root(root).await?, WorkspaceRoot::Folder(_)) {
        return Err(invalid_input(
            "This folder already uses Git. Refresh source control to continue.",
        ));
    }
    let expected = expected.ok_or_else(changed)?;
    if expected.len() != 64 || expected != folder_revision(root).await? {
        return Err(changed());
    }
    let requested = root.to_owned();
    let root_fd = tokio::task::spawn_blocking(move || open_directory(&requested))
        .await
        .map_err(|_| ServiceError::internal())?
        .map_err(|_| changed())?;
    if folder_revision_for(root, &root_fd.metadata().map_err(|_| changed())?) != expected {
        return Err(changed());
    }
    let parent = root.to_owned();
    let stage = tokio::task::spawn_blocking(move || {
        tempfile::Builder::new()
            .prefix(".exec-git-init-")
            .tempdir_in(parent)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| {
        invalid_input("Git could not be initialized. Check that the project folder is writable.")
    })?;
    // Build fresh metadata privately, then publish it with a no-replace rename.
    // An external Git init racing this action is never reinitialized or replaced.
    let stage_path = stage
        .path()
        .to_str()
        .ok_or_else(|| invalid_input("This project folder name is not supported by Git."))?;
    run(
        root,
        &["init", "--initial-branch=main", "--template=", stage_path],
    )
    .await?;
    if expected != folder_revision(root).await?
        || !matches!(inspect_root(root).await?, WorkspaceRoot::Folder(_))
    {
        return Err(changed());
    }
    let root = root.to_owned();
    tokio::task::spawn_blocking(move || publish(&root, &root_fd, stage.path()))
        .await
        .map_err(|_| ServiceError::internal())??;
    Ok(())
}

/// Normal repositories and linked worktrees share the same key as an explicit
/// Initialize action on their main worktree, including the publication edge.
pub(super) fn repository_owner_key(common: PathBuf) -> PathBuf {
    if common.file_name().is_some_and(|name| name == ".git") {
        if let Some(parent) = common.parent() {
            return parent.to_owned();
        }
    }
    common
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn open_directory(path: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn open_directory(_path: &Path) -> std::io::Result<std::fs::File> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "directory pinning unavailable",
    ))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn publish(root: &Path, root_fd: &std::fs::File, stage: &Path) -> Result<(), ServiceError> {
    use std::ffi::CString;
    use std::os::fd::AsRawFd;
    let stage_fd = open_directory(stage).map_err(|_| changed())?;
    let name = CString::new(".git").map_err(|_| changed())?;
    #[cfg(target_os = "macos")]
    let result = unsafe {
        libc::renameatx_np(
            stage_fd.as_raw_fd(),
            name.as_ptr(),
            root_fd.as_raw_fd(),
            name.as_ptr(),
            libc::RENAME_EXCL,
        )
    };
    #[cfg(target_os = "linux")]
    let result = unsafe {
        libc::renameat2(
            stage_fd.as_raw_fd(),
            name.as_ptr(),
            root_fd.as_raw_fd(),
            name.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result != 0 {
        return Err(changed());
    }
    crate::fs::sync_parent_directory(&root.join(".git"));
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn publish(_root: &Path, _root_fd: &std::fs::File, _stage: &Path) -> Result<(), ServiceError> {
    Err(ServiceError::new(
        "unsupported",
        "Initializing Git is not available on this device.",
        false,
    ))
}

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
mod tests {
    use super::*;

    #[test]
    fn publication_never_replaces_racing_git_metadata() {
        let root = tempfile::tempdir().unwrap();
        let stage = tempfile::tempdir_in(root.path()).unwrap();
        std::fs::create_dir(stage.path().join(".git")).unwrap();
        std::fs::write(stage.path().join(".git/ours"), "ours").unwrap();
        std::fs::create_dir(root.path().join(".git")).unwrap();
        std::fs::write(root.path().join(".git/foreign"), "foreign").unwrap();
        let root_fd = open_directory(root.path()).unwrap();
        assert!(publish(root.path(), &root_fd, stage.path()).is_err());
        assert_eq!(
            std::fs::read_to_string(root.path().join(".git/foreign")).unwrap(),
            "foreign"
        );
        assert!(stage.path().join(".git/ours").exists());
    }
}
