use std::io::Write;
use std::path::Path;

use crate::reliability::ServiceError;

use super::{fs_error, inspect_file, FileMetadata, FileMode, EDITABLE_LIMIT};

/// Replace one editable file's contents atomically.
///
/// Ordering is deliberate: classify, enforce the size limit, detect a conflicting
/// on-disk change, write a same-directory temp file, flush it, copy the original
/// permissions, atomically rename over the destination, then make the directory
/// entry durable. Any failure removes the temp file, so a partial save is never
/// visible and no stray `.exec-save-*.tmp` is left in the user's repository.
pub fn save_file_atomically(
    canonical: &Path,
    content: &str,
    expected_modified_at: Option<u64>,
) -> Result<FileMetadata, ServiceError> {
    let before = inspect_file(canonical)?;
    if before.mode != FileMode::Editable || content.len() as u64 > EDITABLE_LIMIT {
        return Err(ServiceError::new(
            "file_too_large",
            "This file is too large to save in the normal editor.",
            false,
        ));
    }
    if expected_modified_at.is_some_and(|expected| expected != before.modified_at) {
        return Err(ServiceError::new(
            "conflict",
            "The file changed on disk. Reopen it before saving.",
            false,
        ));
    }
    let parent = canonical
        .parent()
        .ok_or_else(|| fs_error("The file has no parent folder."))?;
    let permissions = canonical
        .metadata()
        .map_err(|_| fs_error("The repository file is unavailable."))?
        .permissions();
    replace_file_atomically(parent, canonical, content, Some(permissions))?;
    inspect_file(canonical)
}

/// Put `content` at `destination` through a same-directory temporary file and
/// one atomic rename.
///
/// The rename is what makes this safe against everything a partial write would
/// leave behind, and it replaces whatever currently occupies the destination -
/// including a symbolic link - without ever following it. Any failure removes
/// the temporary file, so no stray `.exec-save-*.tmp` is left in a repository.
///
/// `permissions` is applied only when the caller has an original worth
/// preserving. A destination that does not exist yet keeps the process default.
pub fn replace_file_atomically(
    parent: &Path,
    destination: &Path,
    content: &str,
    permissions: Option<std::fs::Permissions>,
) -> Result<(), ServiceError> {
    let temp = parent.join(format!(".exec-save-{}.tmp", uuid::Uuid::new_v4()));
    let save = (|| -> Result<(), ServiceError> {
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|_| fs_error("A temporary save file could not be created."))?;
        output
            .write_all(content.as_bytes())
            .map_err(|_| fs_error("The repository file could not be saved."))?;
        output
            .sync_all()
            .map_err(|_| fs_error("The repository file could not be saved safely."))?;
        if let Some(permissions) = permissions {
            std::fs::set_permissions(&temp, permissions)
                .map_err(|_| fs_error("File permissions could not be preserved."))?;
        }
        std::fs::rename(&temp, destination)
            .map_err(|_| fs_error("The repository file could not be replaced atomically."))?;
        // The rename is atomic for consistency, but the directory entry itself is
        // only durable once the parent is synced. Without this a crash right after
        // saving can lose an acknowledged write even though the file contents
        // were already flushed.
        sync_parent_directory(parent);
        Ok(())
    })();
    if save.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    save
}

/// Best-effort durability for a completed rename.
///
/// Deliberately non-fatal: the save already succeeded and is visible, so a
/// platform that cannot sync a directory handle must not turn a good save into
/// a user-facing error. Failures are recorded for diagnostics only.
pub fn sync_parent_directory(parent: &Path) {
    match std::fs::File::open(parent) {
        // Directory fsync is a no-op on some platforms (notably Windows) and
        // returns an error there rather than failing the save.
        Ok(handle) => {
            if let Err(error) = handle.sync_all() {
                tracing::warn!(target: "fs", kind = ?error.kind(), "parent directory sync failed");
            }
        }
        Err(error) => {
            tracing::warn!(target: "fs", kind = ?error.kind(), "parent directory could not be opened")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("exec-fs-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn leftover_temp_files(directory: &Path) -> bool {
        std::fs::read_dir(directory).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".exec-save-")
        })
    }

    #[test]
    fn atomic_save_replaces_content_preserves_permissions_and_leaves_no_temp_file() {
        let root = temp_dir("save");
        let file = root.join("notes.md");
        std::fs::write(&file, "before").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640)).unwrap();
        }

        let metadata = save_file_atomically(&file, "after", None).unwrap();

        assert_eq!(std::fs::read_to_string(&file).unwrap(), "after");
        assert_eq!(metadata.size, "after".len() as u64);
        assert_eq!(metadata.mode, FileMode::Editable);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&file).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o640, "original permissions must survive");
        }
        assert!(
            !leftover_temp_files(&root),
            "a completed save must leave no .exec-save temp file"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn atomic_save_detects_a_conflicting_on_disk_change_without_writing() {
        let root = temp_dir("conflict");
        let file = root.join("notes.md");
        std::fs::write(&file, "on disk").unwrap();
        let stale_modified_at = inspect_file(&file)
            .unwrap()
            .modified_at
            .saturating_sub(5_000);

        let error = save_file_atomically(&file, "mine", Some(stale_modified_at)).unwrap_err();

        assert_eq!(error.code, "conflict");
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "on disk",
            "a conflicting save must not overwrite the newer file"
        );
        assert!(!leftover_temp_files(&root));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn atomic_save_refuses_content_beyond_the_editable_limit() {
        let root = temp_dir("toolarge");
        let file = root.join("notes.md");
        std::fs::write(&file, "small").unwrap();

        let oversized = "a".repeat(EDITABLE_LIMIT as usize + 1);
        let error = save_file_atomically(&file, &oversized, None).unwrap_err();

        assert_eq!(error.code, "file_too_large");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "small");
        assert!(!leftover_temp_files(&root));
        std::fs::remove_dir_all(root).unwrap();
    }
}
