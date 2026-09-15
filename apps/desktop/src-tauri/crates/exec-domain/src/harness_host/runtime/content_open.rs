//! Artifact-stream admission for Harness Host content.

use super::*;

impl RuntimeEventObserver {
    pub(super) fn open_content(
        &self,
        request: super::protocol::ContentOpenRequest,
    ) -> Result<super::protocol::HarnessContentResponse, super::protocol::HarnessFailure> {
        validate_content_identity(
            &request.session_id,
            &request.exec_turn_id,
            &request.artifact_stream_key,
        )?;
        if request.owner_canonical_key.is_empty()
            || request.owner_canonical_key.len() > 1024
            || request.block_key.is_empty()
            || request.block_key.len() > 256
            || request.ordinal < 0
            || request.content_model_version <= 0
            || request.semantic_type.is_empty()
            || request.semantic_type.len() > 256
            || request.revision < 0
            || request
                .label
                .as_ref()
                .is_some_and(|label| label.is_empty() || label.len() > 512)
            || request.media_type.is_empty()
            || request.media_type.len() > 256
            || request
                .relation
                .as_ref()
                .is_some_and(|relation| relation.is_empty() || relation.len() > 256)
        {
            return Err(content_failure(
                "The local output description is invalid.",
                false,
            ));
        }
        let maximum_bytes = u64::try_from(request.maximum_bytes)
            .ok()
            .filter(|bytes| *bytes > 0 && *bytes <= MAX_ARTIFACT_BYTES)
            .ok_or_else(|| content_failure("The local output is too large.", false))?;
        if let Some(finalized) = self
            .store
            .finalized_artifact_ingest(&request.session_id, &request.artifact_stream_key)
            .map_err(|_| content_failure("Exec could not verify local output.", true))?
        {
            let same_stream = finalized.turn_id == request.exec_turn_id
                && finalized.owner_canonical_key == request.owner_canonical_key
                && finalized.block_key == request.block_key
                && finalized.ordinal == request.ordinal
                && finalized.content_model_version == request.content_model_version
                && finalized.semantic_type == request.semantic_type
                && finalized.label == request.label
                && finalized.revision == request.revision
                && finalized.media_type == request.media_type
                && finalized.relation == request.relation
                && finalized.maximum_bytes == request.maximum_bytes;
            if !same_stream {
                return Err(content_failure(
                    "This local output identity is already in use.",
                    false,
                ));
            }
            return Ok(content_finalized(
                request.session_id,
                request.artifact_stream_key,
                Some(finalized.artifact_id),
                finalized.byte_count,
                finalized.complete,
            ));
        }
        let now = chrono::Utc::now().timestamp();
        let expires_at = now + ARTIFACT_GRANT_TTL_SECONDS;
        let grant = self
            .artifacts
            .create_staging_grant(maximum_bytes, expires_at)
            .map_err(|_| content_failure("Exec could not prepare local output.", true))?;
        let staging_path = match grant.staging_path.to_str() {
            Some(path) => path.to_owned(),
            None => {
                let _ = self
                    .artifacts
                    .abort_staging(&grant.staging_name, maximum_bytes);
                return Err(content_failure(
                    "Exec could not prepare local output.",
                    false,
                ));
            }
        };
        let ingest = NewArtifactIngest {
            id: &grant.ingest_id,
            user_id: &self.user_id,
            conversation_id: &request.session_id,
            turn_id: &request.exec_turn_id,
            owner_canonical_key: &request.owner_canonical_key,
            artifact_stream_key: &request.artifact_stream_key,
            block_key: &request.block_key,
            ordinal: request.ordinal,
            content_model_version: request.content_model_version,
            semantic_type: &request.semantic_type,
            label: request.label.as_deref(),
            revision: request.revision,
            capability_token_hash: &grant.capability_token_hash,
            staging_name: &grant.staging_name,
            media_type: &request.media_type,
            relation: request.relation.as_deref(),
            maximum_bytes,
            expires_at,
            now,
        };
        if self.store.begin_artifact_ingest(ingest).is_err() {
            let _ = self
                .artifacts
                .abort_staging(&grant.staging_name, maximum_bytes);
            return Err(content_failure(
                "Exec could not prepare local output.",
                true,
            ));
        }
        Ok(super::protocol::HarnessContentResponse::GrantResult(
            super::protocol::ContentGrantResult {
                op: "content.grant".into(),
                session_id: request.session_id,
                artifact_stream_key: request.artifact_stream_key,
                staging_path,
                capability_token: grant.capability_token,
                maximum_bytes: request.maximum_bytes,
                expires_at,
            },
        ))
    }
}
