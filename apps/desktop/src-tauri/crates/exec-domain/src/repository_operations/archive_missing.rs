//! Archive an owned record whose workspace folder has already disappeared.

use super::*;

pub(super) async fn finish_if_missing(
    store: Arc<Store>,
    user_id: String,
    thread: Thread,
    mut cancellation: OperationCancellation,
) -> Result<bool, ServiceError> {
    // The caller holds archive admission and has stopped every execution. Do
    // this check now, never reuse a path observation from before shutdown.
    tokio::select! {
        biased;
        _ = cancellation.cancelled() => {
            return Err(safe_error("cancelled", "The operation was cancelled.", false));
        }
        _ = std::future::ready(()) => {}
    }
    // Once this durable check-and-write starts, await its result. Cancelling
    // an in-flight blocking writer would leave its final state unobserved.
    tokio::task::spawn_blocking(move || {
        if !folder_is_missing(Path::new(&thread.worktree_path))? {
            return Ok(false);
        }
        store
            .finish_missing_thread_archive(&user_id, &thread.id, chrono::Utc::now().timestamp())
            .map_err(|_| db_error())?;
        Ok(true)
    })
    .await
    .map_err(|_| db_error())?
}

fn folder_is_missing(path: &Path) -> Result<bool, ServiceError> {
    if !path.is_absolute() {
        return Err(unavailable());
    }
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => Ok(false),
        Ok(_) => Err(unavailable()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            // A dangling ancestor link is unavailable, rather than an absent
            // folder. A normal symlinked ancestor (such as macOS /tmp) is fine.
            let mut ancestor = path.parent();
            while let Some(parent) = ancestor {
                match std::fs::metadata(parent) {
                    Ok(metadata) if metadata.is_dir() => return Ok(true),
                    Ok(_) => return Err(unavailable()),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        match std::fs::symlink_metadata(parent) {
                            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                                ancestor = parent.parent();
                            }
                            _ => return Err(unavailable()),
                        }
                    }
                    Err(_) => return Err(unavailable()),
                }
            }
            Err(unavailable())
        }
        Err(_) => Err(unavailable()),
    }
}

fn unavailable() -> ServiceError {
    safe_error(
        "archive_worktree_unavailable",
        "The work tree folder could not be checked. Restore access and try again.",
        false,
    )
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    #[test]
    fn missing_child_below_a_dangling_symlink_is_unavailable() {
        let root = tempfile::tempdir().unwrap();
        let link = root.path().join("link");
        symlink(root.path().join("absent"), &link).unwrap();
        assert_eq!(
            folder_is_missing(&link.join("tree")).unwrap_err().code,
            "archive_worktree_unavailable"
        );
    }

    #[test]
    fn permission_denied_is_not_an_absent_folder() {
        // Elevated CI can read through mode 000; the ordinary desktop identity
        // is the meaningful execution identity for this filesystem boundary.
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let inaccessible = root.path().join("private");
        std::fs::create_dir(&inaccessible).unwrap();
        std::fs::set_permissions(&inaccessible, std::fs::Permissions::from_mode(0o0)).unwrap();
        let result = folder_is_missing(&inaccessible.join("tree"));
        std::fs::set_permissions(&inaccessible, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(result.unwrap_err().code, "archive_worktree_unavailable");
    }
}
