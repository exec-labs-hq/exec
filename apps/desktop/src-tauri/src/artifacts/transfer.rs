//! Moving and removing artifact folders across the drafts and worktree roots.
//!
//! Drafts live outside the worktree (see `paths::drafts_path_for_worktree`) and may be on a
//! different filesystem, where `rename` fails with `CrossesDevices`; those moves fall back to copy then delete.
//! Individual moves are durable; publishing content and wiring remains two separate moves.
//! A crash between them can leave a split publication; recovery would require a separate journal.
use std::io::ErrorKind;
use std::path::Path;

use exec_domain::reliability::ServiceError;

use super::files::durability::sync_directory;
use super::files::unavailable;

/// Moves a folder. `dst` must not exist. On failure `src` is left intact.
pub(crate) fn move_tree(src: &Path, dst: &Path) -> Result<(), ServiceError> {
    match std::fs::rename(src, dst) {
        Ok(()) => {
            sync_move_parents(src, dst);
            return Ok(());
        }
        Err(error) if error.kind() == ErrorKind::CrossesDevices => {}
        Err(_) => return Err(unavailable()),
    }
    if let Err(error) = copy_tree(src, dst) {
        let _ = std::fs::remove_dir_all(dst);
        return Err(error);
    }
    // Make the complete copy durable before retiring the source.
    if let Some(parent) = dst.parent() {
        sync_directory(parent);
    }
    // The copy is complete and `src` is now redundant; a leftover only wastes space.
    let _ = std::fs::remove_dir_all(src);
    if let Some(parent) = src.parent() {
        sync_directory(parent);
    }
    Ok(())
}

/// Copies regular files and folders. A symlink or special file aborts the copy rather than being followed.
fn copy_tree(src: &Path, dst: &Path) -> Result<(), ServiceError> {
    std::fs::create_dir(dst).map_err(|_| unavailable())?;
    for entry in std::fs::read_dir(src).map_err(|_| unavailable())? {
        let entry = entry.map_err(|_| unavailable())?;
        let kind = entry.file_type().map_err(|_| unavailable())?;
        let target = dst.join(entry.file_name());
        if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if kind.is_file() {
            std::fs::copy(entry.path(), &target).map_err(|_| unavailable())?;
            std::fs::File::open(&target)
                .and_then(|file| file.sync_all())
                .map_err(|_| unavailable())?;
        } else {
            return Err(unavailable());
        }
    }
    sync_directory(dst);
    Ok(())
}

fn sync_move_parents(src: &Path, dst: &Path) {
    if let Some(parent) = dst.parent() {
        sync_directory(parent);
    }
    if src.parent() != dst.parent() {
        if let Some(parent) = src.parent() {
            sync_directory(parent);
        }
    }
}

/// Removes a folder. A folder that is already gone is not an error; any other failure is.
pub(crate) fn remove_tree(path: &Path) -> Result<(), ServiceError> {
    match std::fs::remove_dir_all(path) {
        Ok(()) => {
            if let Some(parent) = path.parent() {
                sync_directory(parent);
            }
            Ok(())
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(_) => Err(unavailable()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("exec-transfer-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn copy_tree_copies_nested_files_and_refuses_symlinks() {
        let root = scratch("copy");
        let src = root.join("src");
        std::fs::create_dir_all(src.join("styles")).unwrap();
        std::fs::write(src.join("index.html"), "a").unwrap();
        std::fs::write(src.join("styles/app.css"), "b").unwrap();
        copy_tree(&src, &root.join("ok")).unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("ok/styles/app.css")).unwrap(),
            "b"
        );

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hosts", src.join("link")).unwrap();
            assert!(copy_tree(&src, &root.join("bad")).is_err());
        }
    }

    #[test]
    fn move_tree_renames_and_remove_tree_tolerates_missing() {
        let root = scratch("move");
        std::fs::create_dir_all(root.join("a")).unwrap();
        std::fs::write(root.join("a/f"), "x").unwrap();
        move_tree(&root.join("a"), &root.join("b")).unwrap();
        assert!(!root.join("a").exists() && root.join("b/f").exists());
        remove_tree(&root.join("b")).unwrap();
        remove_tree(&root.join("b")).unwrap();
    }
}
