use super::*;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    thread_id: String,
    repository_id: String,
}

/// Refuse symlinks at every component, including a missing leaf below a link.
fn validate_path(root: &Path, path: &Path) -> Result<(), ServiceError> {
    if !path.starts_with(root)
        || path == root
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err(io_error("The archived files could not be safely removed."));
    }
    let mut current = PathBuf::new();
    for part in path.components() {
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(io_error("The archived files could not be safely removed."))
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(io_error("The archived files could not be checked.")),
        }
    }
    Ok(())
}

pub(super) fn owned_paths(
    private: &PrivateRoots,
    visible: &VisibleRoots,
    repository: &Repository,
    thread: &Thread,
    conversations: &[String],
    staging: &[String],
) -> Result<Vec<PathBuf>, ServiceError> {
    let mut paths = Vec::new();
    if !thread.worktree_path.is_empty() {
        let path = PathBuf::from(&thread.worktree_path);
        validate_path(&visible.worktrees, &path)?;
        if path.file_name().and_then(|name| name.to_str()) != Some(&thread.id)
            || path
                .strip_prefix(&visible.worktrees)
                .map_err(|_| db_error())?
                .components()
                .count()
                != 2
        {
            return Err(io_error("The archived folder could not be safely removed."));
        }
        paths.push(path);
    }
    paths.extend(owned_chat_paths(private, conversations, staging)?);
    let scope = private.work_scopes.join(&thread.id);
    validate_path(&private.work_scopes, &scope)?;
    paths.push(scope);
    // Receipts retain the repository's name at archive time. Inspect exact
    // thread filenames across renamed families, then verify stored ownership.
    let directories = match std::fs::read_dir(&private.archived) {
        Ok(entries) => Some(entries),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(io_error("The archive files could not be checked.")),
    };
    if let Some(directories) = directories {
        for (index, entry) in directories.enumerate() {
            if index >= 10_000 {
                return Err(io_error(
                    "The archive contains too many folders to delete safely.",
                ));
            }
            let entry = entry.map_err(|_| io_error("The archive files could not be checked."))?;
            let directory = entry.path();
            if !entry.file_type().map_err(|_| db_error())?.is_dir() {
                continue;
            }
            validate_path(&private.archived, &directory)?;
            let receipt = directory.join(format!("{}.json", thread.id));
            validate_path(&private.archived, &receipt)?;
            match std::fs::symlink_metadata(&receipt) {
                Ok(metadata) if metadata.is_file() && metadata.len() <= 16 * 1024 => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                _ => return Err(io_error("The archive metadata could not be checked.")),
            }
            match std::fs::read(&receipt) {
                Ok(bytes) if bytes.len() <= 16 * 1024 => {
                    let identity: Receipt = serde_json::from_slice(&bytes)
                        .map_err(|_| io_error("The archive metadata could not be checked."))?;
                    if identity.thread_id != thread.id || identity.repository_id != repository.id {
                        return Err(io_error(
                            "The archive metadata does not match this work tree.",
                        ));
                    }
                    paths.push(receipt);
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                _ => return Err(io_error("The archive metadata could not be checked.")),
            }
        }
    }
    Ok(paths)
}

pub(super) fn remove_paths(paths: &[PathBuf]) -> Result<(), ServiceError> {
    for path in paths {
        // Recheck after preflight. remove_dir_all does not follow leaf links.
        let parent = path.parent().ok_or_else(db_error)?;
        validate_path(parent, path)?;
        let metadata = match std::fs::symlink_metadata(path) {
            Ok(value) => value,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => {
                return Err(io_error(
                    "Some archived files could not be removed. Try again.",
                ))
            }
        };
        let result = if metadata.is_dir() {
            std::fs::remove_dir_all(path)
        } else {
            std::fs::remove_file(path)
        };
        result.map_err(|_| io_error("Some archived files could not be removed. Try again."))?;
    }
    Ok(())
}

/// A personal chat owns exactly its native Task folder, never a legacy shared scope.
pub(super) fn owned_personal_scope_path(
    private: &PrivateRoots,
    thread: &Thread,
) -> Result<PathBuf, ServiceError> {
    let expected = private.work_scopes.join(&thread.id);
    if thread.kind != crate::store::ThreadKind::Task
        || thread.repository_id.is_some()
        || !thread.branch.is_empty()
        || Path::new(&thread.worktree_path) != expected
    {
        return Err(io_error(
            "The archived task folder could not be safely removed.",
        ));
    }
    validate_path(&private.work_scopes, &expected)?;
    for path in [&private.work_scopes, &expected] {
        match path.canonicalize() {
            Ok(canonical) if canonical == *path => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            _ => {
                return Err(io_error(
                    "The archived task folder could not be safely removed.",
                ))
            }
        }
    }
    Ok(expected)
}

pub(super) fn legacy_blob_paths(
    private: &PrivateRoots,
    stored_paths: &[String],
) -> Result<Vec<PathBuf>, ServiceError> {
    let mut paths = Vec::new();
    let objects = private.conversations.join("objects");
    for stored in stored_paths {
        let path = PathBuf::from(stored);
        if !path.starts_with(&objects) {
            continue;
        }
        validate_path(&objects, &path)?;
        let hash = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(db_error)?;
        if hash.len() != 64
            || !hash.bytes().all(|byte| byte.is_ascii_hexdigit())
            || path != objects.join(&hash[..2]).join(hash)
        {
            return Err(io_error(
                "The archived attachments could not be safely removed.",
            ));
        }
        paths.push(path);
    }
    Ok(paths)
}

pub(super) fn owned_chat_paths(
    private: &PrivateRoots,
    conversations: &[String],
    staging: &[String],
) -> Result<Vec<PathBuf>, ServiceError> {
    let mut paths = Vec::new();
    for id in conversations {
        if id.is_empty()
            || id.len() > 80
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            || matches!(id.as_str(), "." | "..")
            || id.eq_ignore_ascii_case("objects")
            || id.eq_ignore_ascii_case("staging")
        {
            return Err(io_error(
                "The archived chat files could not be safely removed.",
            ));
        }
        let path = private.conversations.join(id);
        validate_path(&private.conversations, &path)?;
        paths.push(path);
    }
    for name in staging {
        if name.is_empty() || name.contains(['/', '\\']) || matches!(name.as_str(), "." | "..") {
            return Err(io_error(
                "The archived attachments could not be safely removed.",
            ));
        }
        let path = private.conversations.join("staging").join(name);
        validate_path(&private.conversations, &path)?;
        paths.push(path);
    }
    Ok(paths)
}
