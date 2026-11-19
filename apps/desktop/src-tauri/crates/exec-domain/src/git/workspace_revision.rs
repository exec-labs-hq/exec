use std::io::Read;
use std::path::Path;

use sha2::{Digest, Sha256};

use crate::reliability::ServiceError;

use super::workspace_process::{deadline, run};
use super::workspace_status::changed;
use super::workspace_types::WorkspaceFile;

const MAX_FILE_CONTENT_HASH_BYTES: u64 = 4 * 1024 * 1024;
const MAX_TOTAL_CONTENT_HASH_BYTES: u64 = 32 * 1024 * 1024;
pub(super) async fn revision_at(
    root: &Path,
    status: &str,
    files: &[WorkspaceFile],
) -> Result<String, ServiceError> {
    let (index, stashes) = tokio::try_join!(
        run(root, &["ls-files", "--stage", "-z"]),
        run(root, &["stash", "list", "--format=%H", "-z"]),
    )?;
    let mut hash = Sha256::new();
    hash.update(status.as_bytes());
    hash.update(index.as_bytes());
    hash.update(stashes.as_bytes());
    let paths = files
        .iter()
        .map(|file| file.path.clone())
        .collect::<Vec<_>>();
    let root = root.to_owned();
    let end = deadline();
    // Content is read off the async runtime through the filesystem layer's
    // no-follow descriptors. A parent/link swap can never redirect the read.
    let worker = tokio::task::spawn_blocking(move || {
        let mut read_total = 0_u64;
        let mut buffer = [0_u8; 64 * 1024];
        for relative in paths {
            if tokio::time::Instant::now() >= end {
                return Err(changed());
            }
            hash.update(relative.as_bytes());
            if let Some(mut file) = crate::fs::relative_regular_file(&root, Path::new(&relative)) {
                let before = file.metadata().map_err(|_| changed())?;
                hash_metadata(&mut hash, &before);
                let hash_full = before.len() <= MAX_FILE_CONTENT_HASH_BYTES
                    && read_total.saturating_add(before.len()) <= MAX_TOTAL_CONTENT_HASH_BYTES;
                if hash_full {
                    hash.update(b"content\0");
                    let mut file_read = 0_u64;
                    loop {
                        if tokio::time::Instant::now() >= end {
                            return Err(changed());
                        }
                        let read = file.read(&mut buffer).map_err(|_| changed())?;
                        if read == 0 {
                            break;
                        }
                        file_read = file_read.saturating_add(read as u64);
                        if file_read > MAX_FILE_CONTENT_HASH_BYTES {
                            return Err(changed());
                        }
                        read_total = read_total.saturating_add(read as u64);
                        hash.update(&buffer[..read]);
                    }
                } else {
                    hash.update(b"metadata-sample\0");
                    if read_total < MAX_TOTAL_CONTENT_HASH_BYTES {
                        let sample = file.read(&mut buffer).map_err(|_| changed())?;
                        read_total = read_total.saturating_add(sample as u64);
                        hash.update(&buffer[..sample]);
                    }
                }
                let after = file.metadata().map_err(|_| changed())?;
                if before.len() != after.len() || before.modified().ok() != after.modified().ok() {
                    return Err(changed());
                }
            } else {
                hash_non_regular(&root, Path::new(&relative), &mut hash)?;
            }
        }
        Ok(format!("{:x}", hash.finalize()))
    });
    tokio::time::timeout_at(end, worker)
        .await
        .map_err(|_| changed())?
        .map_err(|_| ServiceError::internal())?
}

fn hash_metadata(hash: &mut Sha256, metadata: &std::fs::Metadata) {
    hash.update(metadata.len().to_le_bytes());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        hash.update(metadata.dev().to_le_bytes());
        hash.update(metadata.ino().to_le_bytes());
        hash.update(metadata.ctime().to_le_bytes());
        hash.update(metadata.ctime_nsec().to_le_bytes());
    }
    if let Ok(modified) = metadata.modified() {
        if let Ok(stamp) = modified.duration_since(std::time::UNIX_EPOCH) {
            hash.update(stamp.as_nanos().to_le_bytes());
        }
    }
}

fn hash_non_regular(root: &Path, relative: &Path, hash: &mut Sha256) -> Result<(), ServiceError> {
    // Do not descend through a symlink while recording missing/non-regular
    // paths that Git reports after a directory was replaced on disk.
    let mut path = root.to_owned();
    for component in relative.components() {
        path.push(component);
        match std::fs::symlink_metadata(&path) {
            Ok(metadata) => {
                hash_metadata(hash, &metadata);
                if metadata.file_type().is_symlink() {
                    let target = std::fs::read_link(path).map_err(|_| changed())?;
                    hash.update(target.as_os_str().as_encoded_bytes());
                    return Ok(());
                }
                if !metadata.is_dir() {
                    return Err(changed());
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                hash.update(b"missing");
                return Ok(());
            }
            Err(_) => return Err(changed()),
        }
    }
    Ok(())
}
