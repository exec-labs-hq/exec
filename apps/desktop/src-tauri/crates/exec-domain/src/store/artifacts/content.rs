use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

use super::helpers::{sha256, sha256_file, sync_directory};
use super::{ArtifactStore, StoredArtifact, MAX_ARTIFACT_RANGE_BYTES};

impl ArtifactStore {
    /// Copy one immutable artifact to a user-selected path without loading the
    /// body into memory. The adjacent temporary file keeps a failed export
    /// from leaving a truncated destination.
    pub fn export_copy(&self, hash: &str, destination: &Path) -> Result<(), String> {
        let source = self.local_path(hash)?;
        self.copy_to_destination(&source, destination)
    }

    pub fn export_owned_copy(
        &self,
        conversation_id: &str,
        storage_path: &Path,
        destination: &Path,
    ) -> Result<(), String> {
        let source = self.owned_local_path(conversation_id, storage_path)?;
        self.copy_to_destination(&source, destination)
    }

    fn copy_to_destination(&self, source: &Path, destination: &Path) -> Result<(), String> {
        let parent = destination
            .parent()
            .ok_or("artifact export does not have a parent directory")?;
        let file_name = destination
            .file_name()
            .ok_or("artifact export does not have a file name")?;
        let temporary = parent.join(format!(
            ".{}.{}.partial",
            file_name.to_string_lossy(),
            uuid::Uuid::new_v4().simple()
        ));

        let result = (|| -> Result<(), String> {
            let mut input = File::open(source).map_err(|error| error.to_string())?;
            let mut output = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&temporary)
                .map_err(|error| error.to_string())?;
            std::io::copy(&mut input, &mut output).map_err(|error| error.to_string())?;
            output.sync_all().map_err(|error| error.to_string())?;
            fs::rename(&temporary, destination).map_err(|error| error.to_string())?;
            sync_directory(parent);
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result
    }

    /// Store immutable bytes by their SHA-256 identity.
    ///
    /// A completed file is fsynced before its rename. Repeated writes of the
    /// same bytes are deduplicated, but an existing file with the wrong digest
    /// is treated as corruption instead of being silently overwritten.
    pub fn put(&self, bytes: &[u8]) -> Result<StoredArtifact, String> {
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

    pub fn read_range(&self, sha256: &str, offset: u64, length: u64) -> Result<Vec<u8>, String> {
        if length == 0 || length > MAX_ARTIFACT_RANGE_BYTES {
            return Err("artifact range length is outside the supported range".into());
        }
        let path = self.path_for_hash(sha256)?;
        let mut file = File::open(path).map_err(|error| error.to_string())?;
        let total = file.metadata().map_err(|error| error.to_string())?.len();
        if offset > total {
            return Err("artifact range starts beyond the available bytes".into());
        }
        file.seek(SeekFrom::Start(offset))
            .map_err(|error| error.to_string())?;
        let available = total.saturating_sub(offset).min(length);
        let mut bytes = vec![0; available as usize];
        file.read_exact(&mut bytes)
            .map_err(|error| error.to_string())?;
        Ok(bytes)
    }

    pub fn read_owned_range(
        &self,
        conversation_id: &str,
        storage_path: &Path,
        offset: u64,
        length: u64,
    ) -> Result<Vec<u8>, String> {
        if length == 0 || length > MAX_ARTIFACT_RANGE_BYTES {
            return Err("artifact range length is outside the supported range".into());
        }
        let path = self.owned_local_path(conversation_id, storage_path)?;
        let mut file = File::open(path).map_err(|error| error.to_string())?;
        let total = file.metadata().map_err(|error| error.to_string())?.len();
        if offset > total {
            return Err("artifact range starts beyond the available bytes".into());
        }
        file.seek(SeekFrom::Start(offset))
            .map_err(|error| error.to_string())?;
        let available = total.saturating_sub(offset).min(length);
        let mut bytes = vec![0; available as usize];
        file.read_exact(&mut bytes)
            .map_err(|error| error.to_string())?;
        Ok(bytes)
    }
}
