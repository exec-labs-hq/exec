pub mod reconciler;
mod relocate;

use std::fs;
use std::path::Path;

use serde::Serialize;
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsage {
    total_bytes: u64,
}

impl StorageUsage {
    pub fn new(total_bytes: u64) -> Self {
        Self { total_bytes }
    }
}

/// Everything Exec keeps on disk: private data, worktrees and unsaved canvas drafts.
pub fn measured_storage_size(
    private_root: &Path,
    worktrees_root: &Path,
    drafts_root: &Path,
) -> Result<u64, String> {
    [private_root, worktrees_root, drafts_root]
        .into_iter()
        .try_fold(0u64, |total, root| {
            Ok(total.saturating_add(directory_size(root)?))
        })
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

pub fn remove_directory_contents(root: &Path) -> Result<(), String> {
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
    fn usage_counts_private_data_worktrees_and_canvas_drafts_and_tolerates_missing_folders() {
        let root =
            std::env::temp_dir().join(format!("exec-storage-total-{}", uuid::Uuid::new_v4()));
        let (private, worktrees, drafts) = (root.join("p"), root.join("w"), root.join("d"));
        for (folder, bytes) in [
            (&private, &b"1"[..]),
            (&worktrees, &b"22"[..]),
            (&drafts, &b"333"[..]),
        ] {
            fs::create_dir_all(folder).unwrap();
            fs::write(folder.join("file"), bytes).unwrap();
        }
        assert_eq!(
            measured_storage_size(&private, &worktrees, &drafts).unwrap(),
            6
        );
        let absent = root.join("absent");
        assert_eq!(
            measured_storage_size(&private, &worktrees, &absent).unwrap(),
            3
        );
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
