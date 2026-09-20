use std::fs::{self, OpenOptions};

use super::super::Store;
use super::helpers::{sha256, sha256_reader, sync_directory, validate_staging_name};
use super::{
    ArtifactStore, FinalizeStagingRequest, FinalizedArtifact, StoredArtifact, MAX_ARTIFACT_BYTES,
};

impl ArtifactStore {
    /// Create one private Rust-named staging file and a single-use capability.
    pub fn create_staging_grant(
        &self,
        maximum_bytes: u64,
        expires_at: i64,
    ) -> Result<super::ArtifactWriteGrant, String> {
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
        Ok(super::ArtifactWriteGrant {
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
    pub fn finalize_staging(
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
    pub fn abort_staging(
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

    /// Finalize streams whose Host process can no longer own them. Startup
    /// recovers every open row; the idle janitor recovers only expired grants.
    pub fn recover_interrupted(
        &self,
        store: &Store,
        expired_only: bool,
        now: i64,
    ) -> Result<Vec<String>, String> {
        let mut recovered_conversations = Vec::new();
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
                    recovered_conversations.push(ingest.conversation_id);
                    continue;
                }
                Err(error) => return Err(error.to_string()),
            };
            if observed > ingest.maximum_bytes {
                store.finish_unavailable_artifact_ingest(&ingest, observed, now)?;
                recovered_conversations.push(ingest.conversation_id);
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
                    recovered_conversations.push(ingest.conversation_id);
                }
                Ok(None) => {
                    store.finish_unavailable_artifact_ingest(&ingest, 0, now)?;
                    recovered_conversations.push(ingest.conversation_id);
                }
                Err(error) => return Err(error),
            }
        }
        recovered_conversations.sort();
        recovered_conversations.dedup();
        Ok(recovered_conversations)
    }
}
