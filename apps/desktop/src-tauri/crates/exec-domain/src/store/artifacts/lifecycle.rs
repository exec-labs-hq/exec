use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;

use super::helpers::{extension_for_media_type, safe_component, sha256, sync_directory};
use super::{ArtifactStore, FinalizedArtifact, StoredArtifact, MAX_ARTIFACT_BYTES};

impl ArtifactStore {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// Remove the private folder owned by a conversation after its database
    /// rows have committed as deleted. Missing folders are already reconciled.
    pub fn remove_conversation_storage(&self, conversation_id: &str) -> Result<(), String> {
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

    pub fn retry_pending_conversation_removals(&self) -> Result<(), String> {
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

    pub fn capability_matches(token: &str, expected_hash: &str) -> bool {
        sha256(token.as_bytes()) == expected_hash
    }

    /// Atomically write a pasted-text attachment into the private folder owned
    /// by one conversation. The caller persists its ledger rows immediately
    /// afterwards, or removes this exact file if that transaction fails.
    pub fn store_pasted_text(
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
    pub fn remove_owned_files(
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
    pub fn assign_to_conversation(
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
}
