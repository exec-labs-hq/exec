use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::reliability::ServiceError;
use crate::store::{Store, ThreadKind};

use super::{ensure_registered_path, fs_error, workspace_file_entry, FileEntry, FileEntryKind};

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

/** Resolve a Markdown-style relative file reference without accepting a machine path. */
pub fn workspace_file_link_entry(
    worktree: &Path,
    relative_path: &str,
) -> Result<Option<FileEntry>, ServiceError> {
    let Some(requested) = workspace_relative_link_path(worktree, relative_path) else {
        return Ok(None);
    };
    let Ok(path) = workspace_entry_path(worktree, &requested) else {
        return Ok(None);
    };
    let Ok(entry) = workspace_file_entry(&path) else {
        return Ok(None);
    };
    Ok((entry.kind == FileEntryKind::File).then_some(entry))
}

fn workspace_relative_link_path(worktree: &Path, relative_path: &str) -> Option<PathBuf> {
    let relative_path = relative_path.strip_prefix("./").unwrap_or(relative_path);
    if relative_path.is_empty()
        || relative_path.contains('\\')
        || relative_path.chars().any(char::is_control)
        || has_url_scheme(relative_path)
        || relative_path
            .split('/')
            .any(|part| part.is_empty() || matches!(part, "." | ".."))
    {
        return None;
    }
    let requested = Path::new(relative_path);
    if requested.is_absolute() {
        return None;
    }
    Some(worktree.join(requested))
}

fn has_url_scheme(value: &str) -> bool {
    let Some((scheme, _)) = value.split_once(':') else {
        return false;
    };
    let mut characters = scheme.chars();
    characters
        .next()
        .is_some_and(|character| character.is_ascii_alphabetic())
        && characters.all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '+' | '.' | '-')
        })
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

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "exec-workspace-link-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn resolves_only_regular_files_beneath_the_worktree() {
        let root = temp_dir("file").canonicalize().unwrap();
        std::fs::create_dir(root.join("src")).unwrap();
        std::fs::write(root.join("src").join("main.rs"), "fn main() {}\n").unwrap();

        let entry = workspace_file_link_entry(&root, "src/main.rs").unwrap();

        assert_eq!(
            entry.as_ref().map(|value| value.name.as_str()),
            Some("main.rs")
        );
        assert_eq!(
            entry.as_ref().map(|value| value.kind),
            Some(FileEntryKind::File)
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_missing_directories_and_unsafe_relative_references() {
        let root = temp_dir("reject").canonicalize().unwrap();
        std::fs::create_dir(root.join("src")).unwrap();
        std::fs::create_dir(root.join(".git")).unwrap();
        std::fs::write(root.join("src").join("main.rs"), "fn main() {}\n").unwrap();

        for reference in [
            "src",
            "src/missing.rs",
            "../outside.rs",
            "src/../main.rs",
            "/private/example.txt",
            "file:///private/example.txt",
            ".git/config",
            "src\\main.rs",
        ] {
            assert_eq!(
                workspace_file_link_entry(&root, reference).unwrap(),
                None,
                "{reference}"
            );
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}
