use std::fs;
use std::path::{Path, PathBuf};

use super::helpers::{safe_component, sha256_file, sync_directory, validate_staging_name};
use super::{ArtifactStore, StagingDiagnosticEntry};

impl ArtifactStore {
    /// Return staging metadata without exposing file paths or bytes to callers.
    pub fn staging_entries_for_diagnostics(&self) -> Result<Vec<StagingDiagnosticEntry>, String> {
        let staging = self.root.join("staging");
        if !staging.exists() {
            return Ok(Vec::new());
        }
        let mut result = Vec::new();
        for entry in fs::read_dir(staging).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            if !entry.path().is_file() {
                continue;
            }
            let file_name = entry.file_name();
            let name = file_name.to_string_lossy().into_owned();
            let recognized = file_name.to_str().is_some() && validate_staging_name(&name).is_ok();
            let modified_at = entry
                .metadata()
                .and_then(|metadata| metadata.modified())
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .and_then(|duration| i64::try_from(duration.as_secs()).ok())
                .unwrap_or(0);
            result.push(StagingDiagnosticEntry {
                name,
                modified_at,
                recognized,
            });
        }
        Ok(result)
    }

    pub fn stored_files(&self) -> Result<Vec<PathBuf>, String> {
        fn visit(directory: &Path, files: &mut Vec<PathBuf>) -> Result<(), String> {
            let entries = match fs::read_dir(directory) {
                Ok(entries) => entries,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(error.to_string()),
            };
            for entry in entries {
                let entry = entry.map_err(|error| error.to_string())?;
                let metadata =
                    fs::symlink_metadata(entry.path()).map_err(|error| error.to_string())?;
                if metadata.file_type().is_symlink() {
                    continue;
                }
                if metadata.is_dir() {
                    visit(&entry.path(), files)?;
                } else if metadata.is_file() {
                    files.push(entry.path());
                }
            }
            Ok(())
        }

        let mut files = Vec::new();
        let entries = match fs::read_dir(&self.root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(files),
            Err(error) => return Err(error.to_string()),
        };
        for entry in entries {
            let entry = entry.map_err(|error| error.to_string())?;
            if entry.file_name() == "staging" {
                continue;
            }
            let metadata = fs::symlink_metadata(entry.path()).map_err(|error| error.to_string())?;
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                visit(&entry.path(), &mut files)?;
            } else if metadata.is_file() {
                files.push(entry.path());
            }
        }
        Ok(files)
    }

    /// Resolve an authenticated artifact identity to its private local file.
    ///
    /// Callers must obtain the digest from `Store::artifact_for_range_read`.
    /// Keeping this digest-only API on the filesystem owner prevents renderer
    /// supplied paths from crossing the command boundary.
    pub fn local_path(&self, hash: &str) -> Result<PathBuf, String> {
        let path = self.path_for_hash(hash)?;
        if !path.is_file() {
            return Err("artifact is unavailable".into());
        }
        Ok(path)
    }

    pub fn owned_local_path(
        &self,
        conversation_id: &str,
        storage_path: &Path,
    ) -> Result<PathBuf, String> {
        let owner = self
            .root
            .join(safe_component(conversation_id, "conversation"));
        if storage_path == owner || !storage_path.starts_with(&owner) || !storage_path.is_file() {
            return Err("artifact is outside its conversation storage".into());
        }
        Ok(storage_path.to_path_buf())
    }

    pub fn path_for_hash(&self, hash: &str) -> Result<PathBuf, String> {
        if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("artifact hash must be a lowercase SHA-256 hex digest".into());
        }
        let normalized = hash.to_ascii_lowercase();
        if normalized != hash {
            return Err("artifact hash must be a lowercase SHA-256 hex digest".into());
        }
        Ok(self.root.join("objects").join(&hash[..2]).join(hash))
    }

    pub fn promote(&self, staging_path: &Path, hash: &str) -> Result<PathBuf, String> {
        let storage_path = self.path_for_hash(hash)?;
        let parent = storage_path
            .parent()
            .ok_or("artifact path does not have a parent directory")?;
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        if storage_path.exists() {
            if sha256_file(&storage_path)? != hash {
                return Err("artifact content-address collision or corruption".into());
            }
            fs::remove_file(staging_path).map_err(|error| error.to_string())?;
        } else {
            fs::rename(staging_path, &storage_path).map_err(|error| error.to_string())?;
            sync_directory(parent);
        }
        Ok(storage_path)
    }
}
