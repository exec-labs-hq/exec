pub(crate) mod reconciler;
pub(crate) mod relocate;

use std::fs;
use std::path::Path;

use serde::Serialize;
use tauri::AppHandle;

use crate::reliability::ServiceError;
use crate::workspace_paths::{private_roots, visible_roots};

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageUsage {
    total_bytes: u64,
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn storage_usage(app: AppHandle) -> Result<StorageUsage, ServiceError> {
    let private = private_roots(&app)?.root;
    let worktrees = visible_roots(&app)?.worktrees;
    tauri::async_runtime::spawn_blocking(move || measured_storage_size(&private, &worktrees))
        .await
        .map_err(|_| storage_error())?
        .map(|total_bytes| StorageUsage { total_bytes })
        .map_err(|_| storage_error())
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn storage_reclaim(app: AppHandle) -> Result<StorageUsage, ServiceError> {
    let roots = private_roots(&app)?;
    let worktrees = visible_roots(&app)?.worktrees;
    tauri::async_runtime::spawn_blocking(move || {
        remove_directory_contents(&roots.review_cache)?;
        crate::store::backup::retire_stale_backups(&roots.backups)?;
        measured_storage_size(&roots.root, &worktrees)
            .map(|total_bytes| StorageUsage { total_bytes })
    })
    .await
    .map_err(|_| storage_error())?
    .map_err(|_| storage_error())
}

fn measured_storage_size(private_root: &Path, worktrees_root: &Path) -> Result<u64, String> {
    Ok(directory_size(private_root)?.saturating_add(directory_size(worktrees_root)?))
}

fn directory_size(root: &Path) -> Result<u64, String> {
    let metadata = match fs::symlink_metadata(root) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error.to_string()),
    };
    if metadata.file_type().is_symlink() {
        return Ok(0);
    }
    if metadata.is_file() {
        return Ok(metadata.len());
    }
    let mut bytes = 0_u64;
    for entry in fs::read_dir(root).map_err(|error| error.to_string())? {
        bytes = bytes.saturating_add(directory_size(
            &entry.map_err(|error| error.to_string())?.path(),
        )?);
    }
    Ok(bytes)
}

fn remove_directory_contents(root: &Path) -> Result<(), String> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    for entry in entries {
        let path = entry.map_err(|error| error.to_string())?.path();
        let metadata = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
        if metadata.is_dir() && !metadata.file_type().is_symlink() {
            fs::remove_dir_all(path).map_err(|error| error.to_string())?;
        } else {
            fs::remove_file(path).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn storage_error() -> ServiceError {
    ServiceError::new(
        "storage_unavailable",
        "Exec could not inspect local storage. Try again.",
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn size_does_not_follow_symbolic_links() {
        let root = std::env::temp_dir().join(format!("exec-storage-size-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("owned"), b"12345").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("/dev/null", root.join("external")).unwrap();
        assert_eq!(directory_size(&root).unwrap(), 5);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn removing_owned_cache_contents_reduces_reported_usage() {
        let root =
            std::env::temp_dir().join(format!("exec-storage-reclaim-{}", uuid::Uuid::new_v4()));
        let cache = root.join("cache").join("reviews");
        fs::create_dir_all(cache.join("batch")).unwrap();
        fs::write(cache.join("batch").join("result"), vec![7_u8; 4_096]).unwrap();

        let before = directory_size(&root).unwrap();
        remove_directory_contents(&cache).unwrap();
        let after = directory_size(&root).unwrap();

        assert!(after < before);
        assert!(fs::read_dir(&cache).unwrap().next().is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
