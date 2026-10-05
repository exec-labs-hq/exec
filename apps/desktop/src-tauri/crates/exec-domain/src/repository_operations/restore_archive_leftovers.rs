use super::*;

/// Old file-channel writers could recreate only their empty runtime scaffold.
/// Preserve it privately; never overwrite a user folder or replay runtime files.
pub(super) async fn preserve(
    private: &PrivateRoots,
    path: &Path,
    thread: &str,
) -> Result<(), ServiceError> {
    let root = private.work_scopes.clone();
    let source = path.to_path_buf();
    let thread = thread.to_string();
    tokio::task::spawn_blocking(move || {
        if crate::paths::safe_path_component(&thread) != thread {
            return Err(conflict());
        }
        verify_scaffold(&source)?;
        let parent = root.join(thread).join("archive-leftovers");
        validate_directories(&parent)?;
        std::fs::create_dir_all(&parent).map_err(|_| conflict())?;
        validate_directories(&parent)?;
        let destination = parent.join(uuid::Uuid::new_v4().to_string());
        // An exclusive new directory guarantees an absent rename destination.
        std::fs::create_dir(&destination).map_err(|_| conflict())?;
        std::fs::rename(&source, destination.join("worktree")).map_err(|_| conflict())
    })
    .await
    .map_err(|_| db_error())?
}

fn verify_scaffold(root: &Path) -> Result<(), ServiceError> {
    validate_directories(root)?;
    let mut directories = vec![(root.to_path_buf(), 0)];
    let mut count = 0;
    let mut ignore_found = false;
    while let Some((directory, depth)) = directories.pop() {
        for entry in std::fs::read_dir(directory).map_err(|_| conflict())? {
            count += 1;
            if count > 4096 {
                return Err(conflict());
            }
            let entry = entry.map_err(|_| conflict())?;
            let kind = entry.file_type().map_err(|_| conflict())?;
            let name = entry.file_name();
            let name = name.to_str().ok_or_else(conflict)?;
            if depth == 1 && name == ".gitignore" && kind.is_file() {
                if entry.metadata().map_err(|_| conflict())?.len() != 6
                    || std::fs::read(entry.path()).map_err(|_| conflict())? != b"runs/\n"
                {
                    return Err(conflict());
                }
                ignore_found = true;
                continue;
            }
            let allowed = match depth {
                0 => name == ".exec",
                1 => name == "runs",
                2 | 4 => {
                    !name.is_empty()
                        && name.len() <= 128
                        && name
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
                }
                3 => name == "workers",
                5 => matches!(name, "inbox" | "outbox" | "events"),
                _ => false,
            };
            if !allowed || !kind.is_dir() {
                return Err(conflict());
            }
            directories.push((entry.path(), depth + 1));
        }
    }
    if !ignore_found {
        return Err(conflict());
    }
    Ok(())
}

fn validate_directories(path: &Path) -> Result<(), ServiceError> {
    let mut current = PathBuf::new();
    for component in path.components() {
        if matches!(component, std::path::Component::ParentDir) {
            return Err(conflict());
        }
        current.push(component);
        match std::fs::symlink_metadata(&current) {
            Ok(metadata) if !metadata.is_dir() || metadata.file_type().is_symlink() => {
                return Err(conflict())
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(conflict()),
        }
    }
    Ok(())
}

fn conflict() -> ServiceError {
    safe_error("archive_folder_exists", "The original folder contains files that could not be safely moved. Its files and archive have been kept.", false)
}
