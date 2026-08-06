//! Content-addressed storage for payloads intentionally kept out of SQLite.
//!
//! The ledger stores durable metadata and references.  This module owns the
//! corresponding bytes under the workspace artifact root.  It neither guesses
//! which database records are reclaimable nor deletes arbitrary paths: callers
//! provide SHA-256 identities that were proven unreferenced by the store.

// L5 provides the storage primitives before the first oversized-event caller
// is wired.  Keeping the implementation compiled and fully tested prevents a
// later caller from inventing an ad-hoc artifact path.
#![allow(dead_code)]

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

/// One immutable artifact written beneath the configured root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StoredArtifact {
    pub sha256: String,
    pub byte_count: u64,
    pub storage_path: PathBuf,
}

/// The result of a conservative artifact cleanup pass.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct ArtifactGcResult {
    pub deleted: u64,
    pub retained: u64,
}

/// Filesystem half of the local artifact store.
#[derive(Debug, Clone)]
pub(crate) struct ArtifactStore {
    root: PathBuf,
}

impl ArtifactStore {
    pub(crate) fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// Store immutable bytes by their SHA-256 identity.
    ///
    /// A completed file is fsynced before its rename.  Repeated writes of the
    /// same bytes are deduplicated, but an existing file with the wrong digest
    /// is treated as corruption instead of being silently overwritten.
    pub(crate) fn put(&self, bytes: &[u8]) -> Result<StoredArtifact, String> {
        let sha256 = sha256(bytes);
        let storage_path = self.path_for_hash(&sha256)?;
        if storage_path.exists() {
            let actual = sha256_file(&storage_path)?;
            if actual != sha256 {
                return Err("artifact content-address collision or corruption".into());
            }
            return Ok(StoredArtifact {
                sha256,
                byte_count: bytes.len() as u64,
                storage_path,
            });
        }

        let parent = storage_path
            .parent()
            .ok_or("artifact path does not have a parent directory")?;
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        let staging = parent.join(format!(
            ".{}.{}.partial",
            sha256,
            uuid::Uuid::new_v4().simple()
        ));
        let write_result = (|| -> Result<(), String> {
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&staging)
                .map_err(|error| error.to_string())?;
            file.write_all(bytes).map_err(|error| error.to_string())?;
            file.sync_all().map_err(|error| error.to_string())?;
            fs::rename(&staging, &storage_path).map_err(|error| error.to_string())?;
            sync_directory(parent);
            Ok(())
        })();
        if write_result.is_err() {
            let _ = fs::remove_file(&staging);
        }
        write_result?;

        Ok(StoredArtifact {
            sha256,
            byte_count: bytes.len() as u64,
            storage_path,
        })
    }

    /// Delete only candidate hashes proven unreferenced by SQLite and older
    /// than the supplied cutoff.  A malformed candidate is rejected instead
    /// of permitting a path escape from the artifact root.
    pub(crate) fn garbage_collect(
        &self,
        unreferenced_hashes: &[String],
        older_than: std::time::SystemTime,
    ) -> Result<ArtifactGcResult, String> {
        let mut result = ArtifactGcResult::default();
        for hash in unreferenced_hashes {
            let path = self.path_for_hash(hash)?;
            let metadata = match fs::metadata(&path) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error.to_string()),
            };
            let modified = metadata.modified().map_err(|error| error.to_string())?;
            if modified > older_than {
                result.retained += 1;
                continue;
            }
            fs::remove_file(&path).map_err(|error| error.to_string())?;
            result.deleted += 1;
            if let Some(parent) = path.parent() {
                let is_empty = fs::read_dir(parent)
                    .map_err(|error| error.to_string())?
                    .next()
                    .is_none();
                if is_empty {
                    let _ = fs::remove_dir(parent);
                }
            }
        }
        Ok(result)
    }

    fn path_for_hash(&self, hash: &str) -> Result<PathBuf, String> {
        if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("artifact hash must be a lowercase SHA-256 hex digest".into());
        }
        let normalized = hash.to_ascii_lowercase();
        if normalized != hash {
            return Err("artifact hash must be a lowercase SHA-256 hex digest".into());
        }
        Ok(self.root.join(&hash[..2]).join(hash))
    }
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| error.to_string())?;
    let mut digest = Sha256::new();
    let mut buffer = [0_u8; 16 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn sync_directory(parent: &Path) {
    if let Ok(directory) = File::open(parent) {
        let _ = directory.sync_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "exec-artifacts-{tag}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn stores_deduplicated_content_under_a_safe_digest_path() {
        let root = temp_dir("dedupe");
        let store = ArtifactStore::new(&root);
        let first = store.put(b"large tool output").unwrap();
        let second = store.put(b"large tool output").unwrap();

        assert_eq!(first, second);
        assert_eq!(first.storage_path.parent().unwrap().parent().unwrap(), root);
        assert_eq!(fs::read(&first.storage_path).unwrap(), b"large tool output");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn garbage_collection_rejects_path_escapes_and_respects_grace_time() {
        let root = temp_dir("gc");
        let store = ArtifactStore::new(&root);
        let artifact = store.put(b"retained until eligible").unwrap();

        let too_early = store
            .garbage_collect(
                std::slice::from_ref(&artifact.sha256),
                std::time::SystemTime::UNIX_EPOCH,
            )
            .unwrap();
        assert_eq!(
            too_early,
            ArtifactGcResult {
                deleted: 0,
                retained: 1
            }
        );
        assert!(artifact.storage_path.exists());

        let removed = store
            .garbage_collect(&[artifact.sha256], std::time::SystemTime::now())
            .unwrap();
        assert_eq!(removed.deleted, 1);
        assert!(!artifact.storage_path.exists());
        assert!(store
            .garbage_collect(&["../not-a-hash".into()], std::time::SystemTime::now())
            .is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
