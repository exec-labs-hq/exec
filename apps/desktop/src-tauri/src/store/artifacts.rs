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
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use sha2::{Digest, Sha256};

use super::ledger::content_blocks::{
    finalize_pending_block_in_transaction, ContentBlockMutation, ContentBlockStorage, SafeTarget,
};
use super::Store;

pub(crate) const MAX_ARTIFACT_BYTES: u64 = 1024 * 1024 * 1024;
pub(crate) const MAX_ARTIFACT_RANGE_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ArtifactWriteGrant {
    pub ingest_id: String,
    pub capability_token: String,
    pub capability_token_hash: String,
    pub staging_name: String,
    pub staging_path: PathBuf,
    pub maximum_bytes: u64,
    pub expires_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FinalizedArtifact {
    pub artifact: StoredArtifact,
    pub complete: bool,
}

pub(crate) struct FinalizeStagingRequest<'a> {
    pub staging_name: &'a str,
    pub capability_token: &'a str,
    pub expected_token_hash: &'a str,
    pub declared_bytes: u64,
    pub declared_sha256: &'a str,
    pub maximum_bytes: u64,
    pub now: i64,
    pub expires_at: i64,
}

pub(crate) struct NewArtifactIngest<'a> {
    pub id: &'a str,
    pub user_id: &'a str,
    pub conversation_id: &'a str,
    pub turn_id: &'a str,
    pub owner_canonical_key: &'a str,
    pub artifact_stream_key: &'a str,
    pub block_key: &'a str,
    pub ordinal: i64,
    pub content_model_version: i64,
    pub semantic_type: &'a str,
    pub label: Option<&'a str>,
    pub revision: i64,
    pub capability_token_hash: &'a str,
    pub staging_name: &'a str,
    pub media_type: &'a str,
    pub relation: Option<&'a str>,
    pub maximum_bytes: u64,
    pub expires_at: i64,
    pub now: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ArtifactIngestRecord {
    pub id: String,
    pub user_id: String,
    pub conversation_id: String,
    pub turn_id: String,
    pub owner_canonical_key: String,
    pub artifact_stream_key: String,
    pub block_key: String,
    pub ordinal: i64,
    pub content_model_version: i64,
    pub semantic_type: String,
    pub label: Option<String>,
    pub revision: i64,
    pub capability_token_hash: String,
    pub staging_name: String,
    pub media_type: String,
    pub relation: Option<String>,
    pub maximum_bytes: u64,
    pub expires_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FinalizedArtifactIngest {
    pub turn_id: String,
    pub owner_canonical_key: String,
    pub block_key: String,
    pub ordinal: i64,
    pub content_model_version: i64,
    pub semantic_type: String,
    pub label: Option<String>,
    pub revision: i64,
    pub media_type: String,
    pub relation: Option<String>,
    pub maximum_bytes: i64,
    pub artifact_id: String,
    pub byte_count: i64,
    pub complete: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ArtifactReadIdentity {
    pub conversation_id: String,
    pub sha256: String,
    pub byte_count: u64,
    pub storage_path: PathBuf,
}

/// One immutable artifact written beneath the configured root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StoredArtifact {
    pub sha256: String,
    pub byte_count: u64,
    pub storage_path: PathBuf,
}

pub(crate) struct StagingDiagnosticEntry {
    pub name: String,
    pub modified_at: i64,
    pub recognized: bool,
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

    /// Remove the private folder owned by a conversation after its database
    /// rows have committed as deleted. Missing folders are already reconciled.
    pub(crate) fn remove_conversation_storage(&self, conversation_id: &str) -> Result<(), String> {
        let directory = self
            .root
            .join(safe_component(conversation_id, "conversation"));
        if !directory.exists() {
            return Ok(());
        }
        let metadata = fs::symlink_metadata(&directory).map_err(|error| error.to_string())?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("conversation storage is not an owned directory".into());
        }
        fs::write(directory.join(".delete-pending"), b"").map_err(|error| error.to_string())?;
        match fs::remove_dir_all(directory) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }

    pub(crate) fn retry_pending_conversation_removals(&self) -> Result<(), String> {
        let entries = match fs::read_dir(&self.root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.to_string()),
        };
        for entry in entries {
            let directory = entry.map_err(|error| error.to_string())?.path();
            let metadata = fs::symlink_metadata(&directory).map_err(|error| error.to_string())?;
            if metadata.is_dir()
                && !metadata.file_type().is_symlink()
                && directory.join(".delete-pending").is_file()
            {
                fs::remove_dir_all(directory).map_err(|error| error.to_string())?;
            }
        }
        Ok(())
    }

    pub(crate) fn capability_matches(token: &str, expected_hash: &str) -> bool {
        sha256(token.as_bytes()) == expected_hash
    }

    /// Atomically write a pasted-text attachment into the private folder owned
    /// by one conversation. The caller persists its ledger rows immediately
    /// afterwards, or removes this exact file if that transaction fails.
    pub(crate) fn store_pasted_text(
        &self,
        conversation_id: &str,
        text: &str,
        now: i64,
    ) -> Result<StoredArtifact, String> {
        let bytes = text.as_bytes();
        if bytes.is_empty() || bytes.len() as u64 > MAX_ARTIFACT_BYTES {
            return Err("pasted text is outside the supported size".into());
        }
        let conversation = safe_component(conversation_id, "conversation");
        let directory = self.root.join(conversation);
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let metadata = fs::symlink_metadata(&directory).map_err(|error| error.to_string())?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("conversation storage is not an owned directory".into());
        }

        let timestamp = chrono::DateTime::from_timestamp(now, 0)
            .ok_or("artifact timestamp is invalid")?
            .format("%Y-%m-%d-%H%M%S");
        let digest = sha256(bytes);
        let nonce = &uuid::Uuid::new_v4().simple().to_string()[..8];
        let name = format!("{timestamp}-pasted-text-{}-{nonce}.txt", &digest[..8]);
        let destination = directory.join(&name);
        let staging = directory.join(format!(".{name}.partial"));
        let write_result = (|| -> Result<(), String> {
            let mut options = OpenOptions::new();
            options.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(&staging).map_err(|error| error.to_string())?;
            file.write_all(bytes).map_err(|error| error.to_string())?;
            file.sync_all().map_err(|error| error.to_string())?;
            fs::rename(&staging, &destination).map_err(|error| error.to_string())?;
            sync_directory(&directory);
            Ok(())
        })();
        if write_result.is_err() {
            let _ = fs::remove_file(&staging);
        }
        write_result?;

        Ok(StoredArtifact {
            sha256: digest,
            byte_count: bytes.len() as u64,
            storage_path: destination,
        })
    }

    /// Remove files created for a send whose database transaction did not
    /// commit. Every target is revalidated against its conversation owner.
    pub(crate) fn remove_owned_files(
        &self,
        conversation_id: &str,
        paths: &[PathBuf],
    ) -> Result<(), String> {
        for path in paths {
            let owned = self.owned_local_path(conversation_id, path)?;
            match fs::remove_file(owned) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.to_string()),
            }
        }
        let directory = self
            .root
            .join(safe_component(conversation_id, "conversation"));
        sync_directory(&directory);
        Ok(())
    }

    /// Move a verified stream into the folder owned by its conversation.
    ///
    /// The content-addressed staging location is never durable authority. The
    /// final path is readable by a person and can be removed with its owner.
    pub(crate) fn assign_to_conversation(
        &self,
        finalized: FinalizedArtifact,
        conversation_id: &str,
        label: Option<&str>,
        media_type: &str,
        now: i64,
    ) -> Result<FinalizedArtifact, String> {
        let conversation = safe_component(conversation_id, "conversation");
        let label = safe_component(label.unwrap_or("tool-output"), "tool-output");
        let extension = extension_for_media_type(media_type);
        let timestamp = chrono::DateTime::from_timestamp(now, 0)
            .ok_or("artifact timestamp is invalid")?
            .format("%Y-%m-%d-%H%M%S");
        let suffix = &finalized.artifact.sha256[..8];
        let directory = self.root.join(conversation);
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let nonce = &uuid::Uuid::new_v4().simple().to_string()[..8];
        let base = format!("{timestamp}-{label}-{suffix}-{nonce}");
        let mut destination = directory.join(format!("{base}.{extension}"));
        let mut collision = 2_u32;
        while destination.exists() {
            destination = directory.join(format!("{base}-{collision}.{extension}"));
            collision = collision.saturating_add(1);
        }
        fs::rename(&finalized.artifact.storage_path, &destination)
            .map_err(|error| error.to_string())?;
        sync_directory(&directory);
        Ok(FinalizedArtifact {
            artifact: StoredArtifact {
                storage_path: destination,
                ..finalized.artifact
            },
            complete: finalized.complete,
        })
    }

    /// Return staging metadata without exposing file paths or bytes to callers.
    pub(crate) fn staging_entries_for_diagnostics(
        &self,
    ) -> Result<Vec<StagingDiagnosticEntry>, String> {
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

    pub(crate) fn stored_files(&self) -> Result<Vec<PathBuf>, String> {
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
    pub(crate) fn local_path(&self, hash: &str) -> Result<PathBuf, String> {
        let path = self.path_for_hash(hash)?;
        if !path.is_file() {
            return Err("artifact is unavailable".into());
        }
        Ok(path)
    }

    pub(crate) fn owned_local_path(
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

    /// Copy one immutable artifact to a user-selected path without loading the
    /// body into memory. The adjacent temporary file keeps a failed export
    /// from leaving a truncated destination.
    pub(crate) fn export_copy(&self, hash: &str, destination: &Path) -> Result<(), String> {
        let source = self.local_path(hash)?;
        self.copy_to_destination(&source, destination)
    }

    pub(crate) fn export_owned_copy(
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

    /// Create one private Rust-named staging file and a single-use capability.
    pub(crate) fn create_staging_grant(
        &self,
        maximum_bytes: u64,
        expires_at: i64,
    ) -> Result<ArtifactWriteGrant, String> {
        fs::create_dir_all(&self.root).map_err(|error| error.to_string())?;
        if maximum_bytes == 0 || maximum_bytes > MAX_ARTIFACT_BYTES {
            return Err("artifact byte limit is outside the supported range".into());
        }
        let ingest_id = uuid::Uuid::new_v4().to_string();
        let capability_token = uuid::Uuid::new_v4().simple().to_string();
        let capability_token_hash = sha256(capability_token.as_bytes());
        let staging_name = format!("{ingest_id}.partial");
        let staging_dir = self.root.join("staging");
        fs::create_dir_all(&staging_dir).map_err(|error| error.to_string())?;
        let staging_path = staging_dir.join(&staging_name);
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options
            .open(&staging_path)
            .map_err(|error| error.to_string())?;
        sync_directory(&staging_dir);
        Ok(ArtifactWriteGrant {
            ingest_id,
            capability_token,
            capability_token_hash,
            staging_name,
            staging_path,
            maximum_bytes,
            expires_at,
        })
    }

    /// Verify and atomically promote one staged body to its content identity.
    pub(crate) fn finalize_staging(
        &self,
        request: FinalizeStagingRequest<'_>,
    ) -> Result<FinalizedArtifact, String> {
        if request.now > request.expires_at {
            return Err("artifact write grant expired".into());
        }
        if sha256(request.capability_token.as_bytes()) != request.expected_token_hash {
            return Err("artifact write grant is invalid".into());
        }
        validate_staging_name(request.staging_name)?;
        if request.declared_bytes > request.maximum_bytes
            || request.maximum_bytes > MAX_ARTIFACT_BYTES
        {
            return Err("artifact exceeds its granted byte limit".into());
        }
        let staging_path = self.root.join("staging").join(request.staging_name);
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&staging_path)
            .map_err(|error| error.to_string())?;
        let observed = file.metadata().map_err(|error| error.to_string())?.len();
        if observed != request.declared_bytes {
            return Err("artifact byte count does not match the staged file".into());
        }
        let actual_sha256 = sha256_reader(&mut file)?;
        if actual_sha256 != request.declared_sha256 {
            return Err("artifact digest does not match the staged file".into());
        }
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        let storage_path = self.promote(&staging_path, &actual_sha256)?;
        Ok(FinalizedArtifact {
            artifact: StoredArtifact {
                sha256: actual_sha256,
                byte_count: observed,
                storage_path,
            },
            complete: true,
        })
    }

    /// Preserve non-empty interrupted bytes as an explicitly partial artifact.
    pub(crate) fn abort_staging(
        &self,
        staging_name: &str,
        maximum_bytes: u64,
    ) -> Result<Option<FinalizedArtifact>, String> {
        validate_staging_name(staging_name)?;
        let staging_path = self.root.join("staging").join(staging_name);
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&staging_path)
            .map_err(|error| error.to_string())?;
        let observed = file.metadata().map_err(|error| error.to_string())?.len();
        if observed > maximum_bytes || maximum_bytes > MAX_ARTIFACT_BYTES {
            return Err("artifact exceeds its granted byte limit".into());
        }
        if observed == 0 {
            drop(file);
            fs::remove_file(staging_path).map_err(|error| error.to_string())?;
            return Ok(None);
        }
        let digest = sha256_reader(&mut file)?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        let storage_path = self.promote(&staging_path, &digest)?;
        Ok(Some(FinalizedArtifact {
            artifact: StoredArtifact {
                sha256: digest,
                byte_count: observed,
                storage_path,
            },
            complete: false,
        }))
    }

    pub(crate) fn read_range(
        &self,
        sha256: &str,
        offset: u64,
        length: u64,
    ) -> Result<Vec<u8>, String> {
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

    pub(crate) fn read_owned_range(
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

    /// Finalize streams whose Host process can no longer own them. Startup
    /// recovers every open row; the idle janitor recovers only expired grants.
    pub(crate) fn recover_interrupted(
        &self,
        store: &Store,
        expired_only: bool,
        now: i64,
    ) -> Result<(), String> {
        for ingest in store.open_artifact_ingests()? {
            if expired_only && ingest.expires_at > now {
                continue;
            }
            if !store.claim_artifact_ingest_for_recovery(&ingest.id, now)? {
                continue;
            }
            validate_staging_name(&ingest.staging_name)?;
            let staging_path = self.root.join("staging").join(&ingest.staging_name);
            let observed = match staging_path.metadata() {
                Ok(metadata) => metadata.len(),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    store.finish_unavailable_artifact_ingest(&ingest, 0, now)?;
                    continue;
                }
                Err(error) => return Err(error.to_string()),
            };
            if observed > ingest.maximum_bytes {
                store.finish_unavailable_artifact_ingest(&ingest, observed, now)?;
                continue;
            }
            match self.abort_staging(&ingest.staging_name, ingest.maximum_bytes) {
                Ok(Some(finalized)) => {
                    let finalized = self.assign_to_conversation(
                        finalized,
                        &ingest.conversation_id,
                        ingest.label.as_deref(),
                        &ingest.media_type,
                        now,
                    )?;
                    store.finish_artifact_ingest(&ingest, &finalized.artifact, false, now)?;
                }
                Ok(None) => store.finish_unavailable_artifact_ingest(&ingest, 0, now)?,
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    fn path_for_hash(&self, hash: &str) -> Result<PathBuf, String> {
        if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("artifact hash must be a lowercase SHA-256 hex digest".into());
        }
        let normalized = hash.to_ascii_lowercase();
        if normalized != hash {
            return Err("artifact hash must be a lowercase SHA-256 hex digest".into());
        }
        Ok(self.root.join("objects").join(&hash[..2]).join(hash))
    }

    fn promote(&self, staging_path: &Path, hash: &str) -> Result<PathBuf, String> {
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

fn safe_component(value: &str, fallback: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.') {
                character
            } else {
                '-'
            }
        })
        .take(80)
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        fallback.into()
    } else {
        cleaned
    }
}

fn extension_for_media_type(media_type: &str) -> &'static str {
    match media_type {
        "application/json" => "json",
        "text/markdown" => "md",
        "text/html" => "html",
        _ => "txt",
    }
}

impl Store {
    pub(crate) fn finalized_artifact_ingest(
        &self,
        conversation_id: &str,
        artifact_stream_key: &str,
    ) -> Result<Option<FinalizedArtifactIngest>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        connection
            .query_row(
                "SELECT ingest.turn_id,ingest.owner_canonical_key,ingest.block_key, \
                        ingest.ordinal,ingest.content_model_version,ingest.semantic_type, \
                        ingest.label,ingest.revision,ingest.media_type,ingest.relation, \
                        ingest.maximum_bytes,block.artifact_id,block.byte_count,block.complete \
                 FROM artifact_ingests AS ingest \
                 JOIN conversation_item_identities AS identity \
                   ON identity.conversation_id=ingest.conversation_id \
                  AND identity.canonical_key=ingest.owner_canonical_key \
                 JOIN conversation_item_content_blocks AS block \
                   ON block.conversation_item_id=identity.conversation_item_id \
                  AND block.block_key=ingest.block_key \
                  AND block.revision=ingest.revision \
                 WHERE ingest.conversation_id=?1 AND ingest.artifact_stream_key=?2 \
                   AND ingest.status IN ('complete','partial') \
                   AND block.storage_kind='artifact' AND block.artifact_id IS NOT NULL",
                params![conversation_id, artifact_stream_key],
                |row| {
                    Ok(FinalizedArtifactIngest {
                        turn_id: row.get(0)?,
                        owner_canonical_key: row.get(1)?,
                        block_key: row.get(2)?,
                        ordinal: row.get(3)?,
                        content_model_version: row.get(4)?,
                        semantic_type: row.get(5)?,
                        label: row.get(6)?,
                        revision: row.get(7)?,
                        media_type: row.get(8)?,
                        relation: row.get(9)?,
                        maximum_bytes: row.get(10)?,
                        artifact_id: row.get(11)?,
                        byte_count: row.get(12)?,
                        complete: row.get::<_, i64>(13)? == 1,
                    })
                },
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    pub(crate) fn begin_artifact_ingest(
        &self,
        ingest: NewArtifactIngest<'_>,
    ) -> Result<(), String> {
        let mut connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let transaction = connection
            .transaction()
            .map_err(|error| error.to_string())?;
        let owner_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM conversation_turns AS turn \
                 JOIN conversations AS conversation ON conversation.id=turn.conversation_id \
                 JOIN conversation_item_identities AS identity ON identity.conversation_id=conversation.id \
                 JOIN conversation_items AS owner ON owner.id=identity.conversation_item_id \
                 WHERE turn.id=?1 AND conversation.id=?2 AND conversation.user_id=?3 \
                   AND identity.canonical_key=?4 AND owner.turn_id=turn.id \
                   AND owner.deleted_at IS NULL AND EXISTS( \
                     SELECT 1 FROM conversation_item_content_blocks AS block \
                     WHERE block.conversation_item_id=owner.id \
                       AND block.block_key=?5 AND block.ordinal=?6 \
                       AND block.revision=?7 AND block.storage_kind='artifact' \
                       AND block.pending_artifact_stream_key=?8 \
                   ))",
                params![
                    ingest.turn_id,
                    ingest.conversation_id,
                    ingest.user_id,
                    ingest.owner_canonical_key,
                    ingest.block_key,
                    ingest.ordinal,
                    ingest.revision,
                    ingest.artifact_stream_key,
                ],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        if !owner_exists {
            return Err("artifact owner correlation is invalid".into());
        }
        transaction
            .execute(
                "INSERT INTO artifact_ingests( \
                   id,user_id,conversation_id,turn_id,owner_canonical_key,artifact_stream_key, \
                   block_key,ordinal,content_model_version,semantic_type,label,revision, \
                   capability_token_hash,staging_name,media_type,relation,maximum_bytes, \
                   observed_bytes,status,expires_at,started_at,updated_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,0,'open',?18,?19,?19)",
                params![
                    ingest.id,
                    ingest.user_id,
                    ingest.conversation_id,
                    ingest.turn_id,
                    ingest.owner_canonical_key,
                    ingest.artifact_stream_key,
                    ingest.block_key,
                    ingest.ordinal,
                    ingest.content_model_version,
                    ingest.semantic_type,
                    ingest.label,
                    ingest.revision,
                    ingest.capability_token_hash,
                    ingest.staging_name,
                    ingest.media_type,
                    ingest.relation,
                    i64::try_from(ingest.maximum_bytes)
                        .map_err(|_| "artifact limit is too large")?,
                    ingest.expires_at,
                    ingest.now,
                ],
            )
            .map_err(|error| error.to_string())?;
        transaction.commit().map_err(|error| error.to_string())
    }

    pub(crate) fn artifact_ingest(
        &self,
        conversation_id: &str,
        artifact_stream_key: &str,
    ) -> Result<Option<ArtifactIngestRecord>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        connection
            .query_row(
                "SELECT id,user_id,conversation_id,turn_id,owner_canonical_key,artifact_stream_key, \
                        block_key,ordinal,content_model_version,semantic_type,label,revision, \
                        capability_token_hash,staging_name,media_type,relation,maximum_bytes,expires_at \
                 FROM artifact_ingests WHERE conversation_id=?1 AND artifact_stream_key=?2 AND status='open'",
                params![conversation_id, artifact_stream_key],
                artifact_ingest_from_row,
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    pub(crate) fn claim_artifact_ingest(
        &self,
        conversation_id: &str,
        artifact_stream_key: &str,
        now: i64,
    ) -> Result<Option<ArtifactIngestRecord>, String> {
        let ingest = self.artifact_ingest(conversation_id, artifact_stream_key)?;
        let Some(ingest) = ingest else {
            return Ok(None);
        };
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let changed = connection
            .execute(
                "UPDATE artifact_ingests SET status='finalizing',updated_at=?1 \
                 WHERE id=?2 AND status='open'",
                params![now, ingest.id],
            )
            .map_err(|error| error.to_string())?;
        Ok((changed == 1).then_some(ingest))
    }

    pub(crate) fn claim_artifact_ingest_for_recovery(
        &self,
        ingest_id: &str,
        now: i64,
    ) -> Result<bool, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let changed = connection
            .execute(
                "UPDATE artifact_ingests SET status='finalizing',updated_at=?1 \
                 WHERE id=?2 AND status='open'",
                params![now, ingest_id],
            )
            .map_err(|error| error.to_string())?;
        if changed == 1 {
            return Ok(true);
        }
        connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM artifact_ingests \
                 WHERE id=?1 AND status='finalizing')",
                [ingest_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())
    }

    pub(crate) fn release_artifact_ingest(&self, ingest_id: &str, now: i64) -> Result<(), String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let changed = connection
            .execute(
                "UPDATE artifact_ingests SET status='open',updated_at=?1 \
                 WHERE id=?2 AND status='finalizing'",
                params![now, ingest_id],
            )
            .map_err(|error| error.to_string())?;
        if changed != 1 {
            return Err("artifact ingest is no longer finalizing".into());
        }
        Ok(())
    }

    pub(crate) fn finish_artifact_ingest(
        &self,
        ingest: &ArtifactIngestRecord,
        artifact: &StoredArtifact,
        complete: bool,
        now: i64,
    ) -> Result<String, String> {
        let mut connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let transaction = connection
            .transaction()
            .map_err(|error| error.to_string())?;
        let artifact_id = uuid::Uuid::new_v4().to_string();
        transaction
            .execute(
                "INSERT INTO artifact_objects( \
                   id,user_id,conversation_id,sha256,byte_count,media_type,classification,storage_path,created_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,'tool_output',?7,?8)",
                params![
                    artifact_id,
                    ingest.user_id,
                    ingest.conversation_id,
                    artifact.sha256,
                    i64::try_from(artifact.byte_count).map_err(|_| "artifact is too large")?,
                    ingest.media_type,
                    artifact.storage_path.to_string_lossy(),
                    now,
                ],
            )
            .map_err(|error| error.to_string())?;
        let owner_item_id: String = transaction
            .query_row(
                "SELECT conversation_item_id FROM conversation_item_identities \
                 WHERE conversation_id=?1 AND canonical_key=?2",
                params![ingest.conversation_id, ingest.owner_canonical_key],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let block_id = super::ledger::content_block_id(
            &ingest.conversation_id,
            &ingest.owner_canonical_key,
            &ingest.block_key,
        );
        finalize_pending_block_in_transaction(
            &transaction,
            &ContentBlockMutation {
                id: &block_id,
                user_id: &ingest.user_id,
                conversation_item_id: &owner_item_id,
                block_key: &ingest.block_key,
                ordinal: ingest.ordinal,
                content_model_version: ingest.content_model_version,
                semantic_type: &ingest.semantic_type,
                relation: ingest.relation.as_deref(),
                label: ingest.label.as_deref(),
                media_type: Some(&ingest.media_type),
                revision: ingest.revision,
                storage: ContentBlockStorage::Artifact(&artifact_id),
                metadata_json: None,
                complete,
                now,
            },
            &ingest.artifact_stream_key,
        )
        .map_err(|error| error.to_string())?;
        if let Some(preview_key) = ingest.block_key.strip_suffix(".full") {
            let preview: Option<String> = transaction
                .query_row(
                    "SELECT inline_text FROM conversation_item_content_blocks \
                     WHERE conversation_item_id=?1 AND block_key=?2 AND storage_kind='inline_text'",
                    params![owner_item_id, preview_key],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            if let Some(preview) = preview {
                let storage_path = artifact.storage_path.to_string_lossy();
                let updated = preview.replace(
                    "Full output path is recorded after storage completes.",
                    &format!("Full output: {storage_path}"),
                );
                if updated != preview {
                    transaction
                        .execute(
                            "UPDATE conversation_item_content_blocks SET inline_text=?1, \
                               content_sha256=?2,byte_count=?3,updated_at=?4 \
                             WHERE conversation_item_id=?5 AND block_key=?6 AND storage_kind='inline_text'",
                            params![
                                updated,
                                sha256(updated.as_bytes()),
                                i64::try_from(updated.len()).map_err(|_| "artifact preview is too large")?,
                                now,
                                owner_item_id,
                                preview_key,
                            ],
                        )
                        .map_err(|error| error.to_string())?;
                }
            }
        }
        let changed = transaction
            .execute(
                "UPDATE artifact_ingests SET observed_bytes=?1,status=?2,updated_at=?3 \
                 WHERE id=?4 AND status='finalizing'",
                params![
                    i64::try_from(artifact.byte_count).map_err(|_| "artifact is too large")?,
                    if complete { "complete" } else { "partial" },
                    now,
                    ingest.id,
                ],
            )
            .map_err(|error| error.to_string())?;
        if changed != 1 {
            return Err("artifact ingest is no longer open".into());
        }
        super::ledger::recompute_output_disposition(&transaction, &ingest.turn_id)
            .map_err(|error| error.to_string())?;
        transaction.commit().map_err(|error| error.to_string())?;
        Ok(artifact_id)
    }

    pub(crate) fn finish_unavailable_artifact_ingest(
        &self,
        ingest: &ArtifactIngestRecord,
        observed_bytes: u64,
        now: i64,
    ) -> Result<(), String> {
        let mut connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let transaction = connection
            .transaction()
            .map_err(|error| error.to_string())?;
        let owner_item_id: String = transaction
            .query_row(
                "SELECT conversation_item_id FROM conversation_item_identities \
                 WHERE conversation_id=?1 AND canonical_key=?2",
                params![ingest.conversation_id, ingest.owner_canonical_key],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let block_id = super::ledger::content_block_id(
            &ingest.conversation_id,
            &ingest.owner_canonical_key,
            &ingest.block_key,
        );
        finalize_pending_block_in_transaction(
            &transaction,
            &ContentBlockMutation {
                id: &block_id,
                user_id: &ingest.user_id,
                conversation_item_id: &owner_item_id,
                block_key: &ingest.block_key,
                ordinal: ingest.ordinal,
                content_model_version: ingest.content_model_version,
                semantic_type: &ingest.semantic_type,
                relation: ingest.relation.as_deref(),
                label: ingest.label.as_deref(),
                media_type: Some(&ingest.media_type),
                revision: ingest.revision,
                storage: ContentBlockStorage::Reference(SafeTarget::Unavailable),
                metadata_json: None,
                complete: false,
                now,
            },
            &ingest.artifact_stream_key,
        )
        .map_err(|error| error.to_string())?;
        let changed = transaction
            .execute(
                "UPDATE artifact_ingests SET observed_bytes=?1,status='failed',updated_at=?2 \
                 WHERE id=?3 AND status='finalizing'",
                params![
                    i64::try_from(observed_bytes).map_err(|_| "artifact is too large")?,
                    now,
                    ingest.id
                ],
            )
            .map_err(|error| error.to_string())?;
        if changed != 1 {
            return Err("artifact ingest is no longer finalizing".into());
        }
        super::ledger::recompute_output_disposition(&transaction, &ingest.turn_id)
            .map_err(|error| error.to_string())?;
        transaction.commit().map_err(|error| error.to_string())
    }

    pub(crate) fn open_artifact_ingests(&self) -> Result<Vec<ArtifactIngestRecord>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let mut statement = connection
            .prepare(
                "SELECT id,user_id,conversation_id,turn_id,owner_canonical_key,artifact_stream_key, \
                        block_key,ordinal,content_model_version,semantic_type,label,revision, \
                        capability_token_hash,staging_name,media_type,relation,maximum_bytes,expires_at \
                 FROM artifact_ingests WHERE status IN ('open','finalizing') ORDER BY started_at,id",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], artifact_ingest_from_row)
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    }

    pub(crate) fn artifact_for_range_read(
        &self,
        user_id: &str,
        artifact_id: &str,
    ) -> Result<Option<ArtifactReadIdentity>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        connection
            .query_row(
                "SELECT object.conversation_id,object.sha256,object.byte_count,object.storage_path \
                 FROM artifact_objects AS object \
                 WHERE object.id=?1 AND object.user_id=?2 AND object.deleted_at IS NULL AND EXISTS( \
                   SELECT 1 FROM conversation_item_artifacts AS link \
                   JOIN conversation_items AS item ON item.id=link.conversation_item_id \
                   WHERE link.artifact_id=object.id AND item.user_id=?2 AND item.deleted_at IS NULL \
                 )",
                params![artifact_id, user_id],
                |row| {
                    let byte_count: i64 = row.get(2)?;
                    Ok(ArtifactReadIdentity {
                        conversation_id: row.get(0)?,
                        sha256: row.get(1)?,
                        byte_count: byte_count.try_into().map_err(|error| {
                            rusqlite::Error::FromSqlConversionFailure(
                                2,
                                rusqlite::types::Type::Integer,
                                Box::new(error),
                            )
                        })?,
                        storage_path: PathBuf::from(row.get::<_, String>(3)?),
                    })
                },
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    pub(crate) fn item_artifacts(
        &self,
        user_id: &str,
        item_id: &str,
    ) -> Result<Vec<ItemArtifactSummary>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let mut statement = connection
            .prepare(
                "SELECT object.id, object.byte_count, object.media_type, object.storage_path \
                 FROM artifact_objects AS object \
                 JOIN conversation_item_artifacts AS link ON link.artifact_id = object.id \
                 JOIN conversation_items AS item ON item.id = link.conversation_item_id \
                 WHERE item.id = ?1 AND item.user_id = ?2 AND item.deleted_at IS NULL \
                   AND object.deleted_at IS NULL \
                 ORDER BY link.created_at",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![item_id, user_id], |row| {
                let byte_count: i64 = row.get(1)?;
                Ok(ItemArtifactSummary {
                    artifact_id: row.get(0)?,
                    byte_count: byte_count.max(0) as u64,
                    media_type: row.get(2)?,
                    storage_path: row.get(3)?,
                })
            })
            .map_err(|error| error.to_string())?;
        let mut result = Vec::new();
        for row in rows {
            result.push(row.map_err(|error| error.to_string())?);
        }
        Ok(result)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemArtifactSummary {
    pub artifact_id: String,
    pub byte_count: u64,
    pub media_type: String,
    pub storage_path: String,
}

fn artifact_ingest_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ArtifactIngestRecord> {
    let maximum_bytes: i64 = row.get(16)?;
    Ok(ArtifactIngestRecord {
        id: row.get(0)?,
        user_id: row.get(1)?,
        conversation_id: row.get(2)?,
        turn_id: row.get(3)?,
        owner_canonical_key: row.get(4)?,
        artifact_stream_key: row.get(5)?,
        block_key: row.get(6)?,
        ordinal: row.get(7)?,
        content_model_version: row.get(8)?,
        semantic_type: row.get(9)?,
        label: row.get(10)?,
        revision: row.get(11)?,
        capability_token_hash: row.get(12)?,
        staging_name: row.get(13)?,
        media_type: row.get(14)?,
        relation: row.get(15)?,
        maximum_bytes: maximum_bytes.try_into().map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                16,
                rusqlite::types::Type::Integer,
                Box::new(error),
            )
        })?,
        expires_at: row.get(17)?,
    })
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| error.to_string())?;
    sha256_reader(&mut file)
}

fn sha256_reader(file: &mut File) -> Result<String, String> {
    file.seek(SeekFrom::Start(0))
        .map_err(|error| error.to_string())?;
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

fn validate_staging_name(name: &str) -> Result<(), String> {
    let Some(id) = name.strip_suffix(".partial") else {
        return Err("artifact staging identity is invalid".into());
    };
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| "artifact staging identity is invalid".into())
}

fn sync_directory(parent: &Path) {
    if let Ok(directory) = File::open(parent) {
        let _ = directory.sync_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::ledger::{
        AppendItem, BeginUserTurn, ContentOrigin, ItemKind, ItemMutation, ItemSource, NewTurn,
    };

    fn temp_dir(tag: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "exec-artifacts-{tag}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn store_with_artifact_owner() -> Store {
        let store = crate::store::tests::store_with_conversation();
        store
            .begin_user_turn(BeginUserTurn {
                item: AppendItem {
                    id: "user-item-1",
                    conversation_id: "conversation-1",
                    user_id: "user-1",
                    source: ItemSource::User,
                    kind: ItemKind::UserMessage,
                    native_event_id: None,
                    turn_id: None,
                    parent_item_id: None,
                    content_origin: ContentOrigin::HumanProvided,
                    rights_basis: "user_authored",
                    text_content: Some("Run the tool"),
                    payload_json: None,
                    now: 10,
                },
                turn: NewTurn {
                    id: "turn-1",
                    conversation_id: "conversation-1",
                    user_item_id: "user-item-1",
                    native_turn_id: Some("native-turn-1"),
                    harness_id: "codex",
                    model_id: None,
                    adapter_version: None,
                    now: 10,
                },
            })
            .unwrap();
        store
            .upsert_current_item(ItemMutation {
                id: "tool-item-1",
                conversation_id: "conversation-1",
                user_id: "user-1",
                canonical_key: "tool:1",
                turn_id: Some("turn-1"),
                parent_item_id: None,
                source: ItemSource::Harness,
                kind: ItemKind::Activity,
                semantic_type: "tool_call",
                revision: 1,
                normalized_status: Some("working"),
                native_status: Some("in_progress"),
                content_origin: ContentOrigin::HarnessGenerated,
                rights_basis: "harness_output",
                text_content: Some("Running tool"),
                payload_json: None,
                recovered: false,
                post_settlement: false,
                now: 11,
            })
            .unwrap();
        let block_id = crate::store::ledger::content_block_id("conversation-1", "tool:1", "stdout");
        store
            .upsert_content_block(ContentBlockMutation {
                id: &block_id,
                user_id: "user-1",
                conversation_item_id: "tool-item-1",
                block_key: "stdout",
                ordinal: 0,
                content_model_version: 1,
                semantic_type: "tool_output",
                relation: Some("vendor.stdout"),
                label: Some("Command output"),
                media_type: Some("text/plain"),
                revision: 1,
                storage: ContentBlockStorage::PendingArtifact("stdout:1"),
                metadata_json: None,
                complete: false,
                now: 11,
            })
            .unwrap();
        store
    }

    fn new_ingest<'a>(grant: &'a ArtifactWriteGrant) -> NewArtifactIngest<'a> {
        NewArtifactIngest {
            id: &grant.ingest_id,
            user_id: "user-1",
            conversation_id: "conversation-1",
            turn_id: "turn-1",
            owner_canonical_key: "tool:1",
            artifact_stream_key: "stdout:1",
            block_key: "stdout",
            ordinal: 0,
            content_model_version: 1,
            semantic_type: "tool_output",
            label: Some("Command output"),
            revision: 1,
            capability_token_hash: &grant.capability_token_hash,
            staging_name: &grant.staging_name,
            media_type: "text/plain",
            relation: Some("vendor.stdout"),
            maximum_bytes: grant.maximum_bytes,
            expires_at: grant.expires_at,
            now: 12,
        }
    }

    #[test]
    fn stores_deduplicated_content_under_a_safe_digest_path() {
        let root = temp_dir("dedupe");
        let store = ArtifactStore::new(&root);
        let first = store.put(b"large tool output").unwrap();
        let second = store.put(b"large tool output").unwrap();

        assert_eq!(first, second);
        assert_eq!(
            first.storage_path.parent().unwrap().parent().unwrap(),
            root.join("objects")
        );
        assert_eq!(fs::read(&first.storage_path).unwrap(), b"large tool output");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn pasted_text_is_atomically_owned_by_its_conversation() {
        let root = temp_dir("pasted-text");
        let store = ArtifactStore::new(&root);
        let body = "first line\nsecond line";

        let artifact = store
            .store_pasted_text("conversation-1", body, 100)
            .unwrap();

        assert_eq!(
            artifact.storage_path.parent(),
            Some(root.join("conversation-1").as_path())
        );
        assert!(artifact
            .storage_path
            .file_name()
            .is_some_and(|name| name.to_string_lossy().contains("pasted-text")));
        assert_eq!(fs::read(&artifact.storage_path).unwrap(), body.as_bytes());
        assert_eq!(
            store
                .owned_local_path("conversation-1", &artifact.storage_path)
                .unwrap(),
            artifact.storage_path
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_capability_grant_finalizes_only_its_exact_private_staging_file() {
        let root = temp_dir("grant");
        let store = ArtifactStore::new(&root);
        let grant = store.create_staging_grant(1024, 100).unwrap();
        fs::write(&grant.staging_path, b"exact tool output").unwrap();
        let digest = sha256(b"exact tool output");

        assert!(store
            .finalize_staging(FinalizeStagingRequest {
                staging_name: &grant.staging_name,
                capability_token: "wrong-token",
                expected_token_hash: &grant.capability_token_hash,
                declared_bytes: 17,
                declared_sha256: &digest,
                maximum_bytes: grant.maximum_bytes,
                now: 10,
                expires_at: grant.expires_at,
            })
            .is_err());
        assert!(store
            .finalize_staging(FinalizeStagingRequest {
                staging_name: &grant.staging_name,
                capability_token: &grant.capability_token,
                expected_token_hash: &grant.capability_token_hash,
                declared_bytes: 17,
                declared_sha256: &digest,
                maximum_bytes: grant.maximum_bytes,
                now: 101,
                expires_at: grant.expires_at,
            })
            .is_err());
        assert!(store
            .finalize_staging(FinalizeStagingRequest {
                staging_name: &grant.staging_name,
                capability_token: &grant.capability_token,
                expected_token_hash: &grant.capability_token_hash,
                declared_bytes: 17,
                declared_sha256: &"0".repeat(64),
                maximum_bytes: grant.maximum_bytes,
                now: 10,
                expires_at: grant.expires_at,
            })
            .is_err());
        let finalized = store
            .finalize_staging(FinalizeStagingRequest {
                staging_name: &grant.staging_name,
                capability_token: &grant.capability_token,
                expected_token_hash: &grant.capability_token_hash,
                declared_bytes: 17,
                declared_sha256: &digest,
                maximum_bytes: grant.maximum_bytes,
                now: 10,
                expires_at: grant.expires_at,
            })
            .unwrap();

        assert!(finalized.complete);
        assert_eq!(
            fs::read(finalized.artifact.storage_path).unwrap(),
            b"exact tool output"
        );
        assert!(!grant.staging_path.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn finalization_refuses_a_corrupt_existing_content_address() {
        let root = temp_dir("corrupt-object");
        let store = ArtifactStore::new(&root);
        let existing = store.put(b"same bytes").unwrap();
        fs::write(&existing.storage_path, b"corrupt").unwrap();
        let grant = store.create_staging_grant(1024, 100).unwrap();
        fs::write(&grant.staging_path, b"same bytes").unwrap();

        assert!(store
            .finalize_staging(FinalizeStagingRequest {
                staging_name: &grant.staging_name,
                capability_token: &grant.capability_token,
                expected_token_hash: &grant.capability_token_hash,
                declared_bytes: 10,
                declared_sha256: &sha256(b"same bytes"),
                maximum_bytes: grant.maximum_bytes,
                now: 10,
                expires_at: grant.expires_at,
            })
            .is_err());
        assert!(grant.staging_path.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn interruption_preserves_nonempty_bytes_as_partial_and_discards_empty_staging() {
        let root = temp_dir("partial");
        let store = ArtifactStore::new(&root);
        let partial = store.create_staging_grant(1024, 100).unwrap();
        fs::write(&partial.staging_path, b"partial output").unwrap();
        let finalized = store
            .abort_staging(&partial.staging_name, partial.maximum_bytes)
            .unwrap()
            .unwrap();
        assert!(!finalized.complete);
        assert_eq!(
            fs::read(finalized.artifact.storage_path).unwrap(),
            b"partial output"
        );

        let empty = store.create_staging_grant(1024, 100).unwrap();
        assert_eq!(
            store
                .abort_staging(&empty.staging_name, empty.maximum_bytes)
                .unwrap(),
            None
        );
        assert!(!empty.staging_path.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn range_reads_are_bounded_and_never_accept_a_path() {
        let root = temp_dir("range");
        let store = ArtifactStore::new(&root);
        let artifact = store.put(b"0123456789").unwrap();

        assert_eq!(store.read_range(&artifact.sha256, 3, 4).unwrap(), b"3456");
        assert!(store
            .read_range(&artifact.sha256, 0, MAX_ARTIFACT_RANGE_BYTES + 1)
            .is_err());
        assert!(store.read_range("../../secret", 0, 1).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn artifact_export_streams_to_a_user_destination_without_exposing_source_paths() {
        let root = temp_dir("export-source");
        let export_root = temp_dir("export-destination");
        let store = ArtifactStore::new(&root);
        let artifact = store.put(b"saved tool output").unwrap();
        let destination = export_root.join("output.txt");

        store.export_copy(&artifact.sha256, &destination).unwrap();

        assert_eq!(fs::read(&destination).unwrap(), b"saved tool output");
        assert!(store.export_copy("../../secret", &destination).is_err());
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(export_root).unwrap();
    }

    #[test]
    fn a_hundred_megabyte_stream_finalizes_without_loading_it_as_one_buffer() {
        let root = temp_dir("large");
        let store = ArtifactStore::new(&root);
        let bytes = 100 * 1024 * 1024_u64;
        let grant = store.create_staging_grant(bytes, 100).unwrap();
        let chunk = [0x5a_u8; 64 * 1024];
        let mut digest = Sha256::new();
        let mut file = OpenOptions::new()
            .write(true)
            .open(&grant.staging_path)
            .unwrap();
        for _ in 0..(bytes / chunk.len() as u64) {
            file.write_all(&chunk).unwrap();
            digest.update(chunk);
        }
        drop(file);
        let expected = format!("{:x}", digest.finalize());

        let finalized = store
            .finalize_staging(FinalizeStagingRequest {
                staging_name: &grant.staging_name,
                capability_token: &grant.capability_token,
                expected_token_hash: &grant.capability_token_hash,
                declared_bytes: bytes,
                declared_sha256: &expected,
                maximum_bytes: grant.maximum_bytes,
                now: 10,
                expires_at: grant.expires_at,
            })
            .unwrap();
        assert_eq!(finalized.artifact.byte_count, bytes);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ingest_finalization_is_single_use_and_range_reads_require_a_live_owned_reference() {
        let root = temp_dir("ingest");
        let artifacts = ArtifactStore::new(&root);
        let store = store_with_artifact_owner();
        let grant = artifacts.create_staging_grant(1024, 100).unwrap();
        store.begin_artifact_ingest(new_ingest(&grant)).unwrap();
        fs::write(&grant.staging_path, b"durable output").unwrap();
        let digest = sha256(b"durable output");
        let ingest = store
            .claim_artifact_ingest("conversation-1", "stdout:1", 20)
            .unwrap()
            .unwrap();
        let finalized = artifacts
            .finalize_staging(FinalizeStagingRequest {
                staging_name: &grant.staging_name,
                capability_token: &grant.capability_token,
                expected_token_hash: &grant.capability_token_hash,
                declared_bytes: 14,
                declared_sha256: &digest,
                maximum_bytes: grant.maximum_bytes,
                now: 20,
                expires_at: grant.expires_at,
            })
            .unwrap();
        let artifact_id = store
            .finish_artifact_ingest(&ingest, &finalized.artifact, true, 20)
            .unwrap();
        let replay = store
            .finalized_artifact_ingest("conversation-1", "stdout:1")
            .unwrap()
            .expect("a deterministic stream must resolve to its finalized artifact");
        assert_eq!(replay.artifact_id, artifact_id);
        assert_eq!(replay.byte_count, 14);
        assert!(replay.complete);

        assert!(store
            .finish_artifact_ingest(&ingest, &finalized.artifact, true, 21)
            .is_err());
        let identity = store
            .artifact_for_range_read("user-1", &artifact_id)
            .unwrap()
            .unwrap();
        assert_eq!(identity.sha256, digest);
        assert_eq!(identity.byte_count, 14);
        assert_eq!(
            artifacts.read_range(&identity.sha256, 8, 6).unwrap(),
            b"output"
        );
        assert!(store
            .artifact_for_range_read("user-2", &artifact_id)
            .unwrap()
            .is_none());
        let connection = store.connection.lock().unwrap();
        let (storage_kind, block_artifact_id, complete): (String, String, i64) = connection
            .query_row(
                "SELECT storage_kind,artifact_id,complete \
                 FROM conversation_item_content_blocks WHERE block_key='stdout'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(storage_kind, "artifact");
        assert_eq!(block_artifact_id, artifact_id);
        assert_eq!(complete, 1);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn finalized_output_path_is_written_into_the_durable_preview() {
        let root = temp_dir("preview-path");
        let artifacts = ArtifactStore::new(&root);
        let store = store_with_artifact_owner();
        let artifact_block_id =
            crate::store::ledger::content_block_id("conversation-1", "tool:1", "stdout.full");
        store
            .connection
            .lock()
            .unwrap()
            .execute(
                "UPDATE conversation_item_content_blocks SET id=?1,block_key='stdout.full' \
                 WHERE conversation_item_id='tool-item-1' AND block_key='stdout'",
                [artifact_block_id],
            )
            .unwrap();
        let preview_id =
            crate::store::ledger::content_block_id("conversation-1", "tool:1", "stdout");
        store
            .upsert_content_block(ContentBlockMutation {
                id: &preview_id,
                user_id: "user-1",
                conversation_item_id: "tool-item-1",
                block_key: "stdout",
                ordinal: 1,
                content_model_version: 1,
                semantic_type: "tool_output.preview",
                relation: Some("tool_output"),
                label: Some("Command output"),
                media_type: Some("text/plain"),
                revision: 1,
                storage: ContentBlockStorage::InlineText(
                    "head\n\n[10 bytes omitted. Full output path is recorded after storage completes.]\n\ntail",
                ),
                metadata_json: None,
                complete: true,
                now: 11,
            })
            .unwrap();
        let grant = artifacts.create_staging_grant(1024, 100).unwrap();
        let mut request = new_ingest(&grant);
        request.block_key = "stdout.full";
        store.begin_artifact_ingest(request).unwrap();
        fs::write(&grant.staging_path, b"durable output").unwrap();
        let ingest = store
            .claim_artifact_ingest("conversation-1", "stdout:1", 20)
            .unwrap()
            .unwrap();
        let finalized = artifacts
            .finalize_staging(FinalizeStagingRequest {
                staging_name: &grant.staging_name,
                capability_token: &grant.capability_token,
                expected_token_hash: &grant.capability_token_hash,
                declared_bytes: 14,
                declared_sha256: &sha256(b"durable output"),
                maximum_bytes: grant.maximum_bytes,
                now: 20,
                expires_at: grant.expires_at,
            })
            .unwrap();

        store
            .finish_artifact_ingest(&ingest, &finalized.artifact, true, 20)
            .unwrap();

        let preview: String = store
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT inline_text FROM conversation_item_content_blocks \
                 WHERE conversation_item_id='tool-item-1' AND block_key='stdout'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(preview.contains(&format!(
            "Full output: {}",
            finalized.artifact.storage_path.display()
        )));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn empty_abort_closes_the_ingest_without_creating_an_artifact() {
        let root = temp_dir("empty-ingest");
        let artifacts = ArtifactStore::new(&root);
        let store = store_with_artifact_owner();
        let grant = artifacts.create_staging_grant(1024, 100).unwrap();
        store.begin_artifact_ingest(new_ingest(&grant)).unwrap();

        assert_eq!(
            artifacts
                .abort_staging(&grant.staging_name, grant.maximum_bytes)
                .unwrap(),
            None
        );
        let ingest = store
            .claim_artifact_ingest("conversation-1", "stdout:1", 20)
            .unwrap()
            .unwrap();
        store
            .finish_unavailable_artifact_ingest(&ingest, 0, 20)
            .unwrap();
        assert!(store
            .artifact_ingest("conversation-1", "stdout:1")
            .unwrap()
            .is_none());
        let connection = store.connection.lock().unwrap();
        let status: String = connection
            .query_row(
                "SELECT status FROM artifact_ingests WHERE id=?1",
                [&grant.ingest_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "failed");
        let (storage_kind, target, complete): (String, String, i64) = connection
            .query_row(
                "SELECT storage_kind,reference_json,complete \
                 FROM conversation_item_content_blocks WHERE block_key='stdout'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(storage_kind, "reference");
        assert_eq!(target, r#"{"kind":"unavailable"}"#);
        assert_eq!(complete, 0);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn idle_recovery_waits_for_expiry_then_preserves_verified_partial_bytes() {
        let root = temp_dir("idle-recovery");
        let artifacts = ArtifactStore::new(&root);
        let store = store_with_artifact_owner();
        let grant = artifacts.create_staging_grant(1024, 100).unwrap();
        store.begin_artifact_ingest(new_ingest(&grant)).unwrap();
        fs::write(&grant.staging_path, b"partial after crash").unwrap();

        artifacts.recover_interrupted(&store, true, 99).unwrap();
        assert!(grant.staging_path.exists());
        assert!(store
            .artifact_ingest("conversation-1", "stdout:1")
            .unwrap()
            .is_some());

        artifacts.recover_interrupted(&store, true, 101).unwrap();
        assert!(!grant.staging_path.exists());
        assert!(store
            .artifact_ingest("conversation-1", "stdout:1")
            .unwrap()
            .is_none());
        let connection = store.connection.lock().unwrap();
        let (status, byte_count, artifact_count): (String, i64, i64) = connection
            .query_row(
                "SELECT ingest.status,ingest.observed_bytes, \
                   (SELECT COUNT(*) FROM conversation_item_artifacts AS link \
                    JOIN artifact_objects AS object ON object.id=link.artifact_id \
                    WHERE object.byte_count=19) \
                 FROM artifact_ingests AS ingest WHERE ingest.id=?1",
                [&grant.ingest_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(status, "partial");
        assert_eq!(byte_count, 19);
        assert_eq!(artifact_count, 1);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn an_ingest_rejects_the_wrong_turn_owner() {
        let root = temp_dir("budget");
        let artifacts = ArtifactStore::new(&root);
        let store = store_with_artifact_owner();
        let grant = artifacts.create_staging_grant(1024, 100).unwrap();
        let mut invalid = new_ingest(&grant);
        invalid.owner_canonical_key = "missing-owner";
        assert!(store.begin_artifact_ingest(invalid).is_err());
        fs::remove_file(grant.staging_path).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
