//! Artifact-stream finalization for Harness Host content.

use super::*;

impl RuntimeEventObserver {
    pub(super) fn close_content(
        &self,
        request: super::protocol::ContentCloseRequest,
    ) -> Result<super::protocol::HarnessContentResponse, super::protocol::HarnessFailure> {
        validate_content_identity(
            &request.session_id,
            &request.exec_turn_id,
            &request.artifact_stream_key,
        )?;
        let now = chrono::Utc::now().timestamp();
        let ingest = self
            .store
            .claim_artifact_ingest(&request.session_id, &request.artifact_stream_key, now)
            .map_err(|_| content_failure("Exec could not verify local output.", true))?
            .ok_or_else(|| content_failure("This local output is no longer available.", false))?;
        if ingest.turn_id != request.exec_turn_id {
            let _ = self.store.release_artifact_ingest(&ingest.id, now);
            return Err(content_failure(
                "This local output is no longer available.",
                false,
            ));
        }
        let byte_count = match u64::try_from(request.byte_count) {
            Ok(byte_count) => byte_count,
            Err(_) => {
                let _ = self.store.release_artifact_ingest(&ingest.id, now);
                return Err(content_failure("The local output size is invalid.", false));
            }
        };
        if request.sha256.len() != 64
            || !request
                .sha256
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            let _ = self.store.release_artifact_ingest(&ingest.id, now);
            return Err(content_failure(
                "The local output checksum is invalid.",
                false,
            ));
        }
        let finalized = match self
            .artifacts
            .finalize_staging(FinalizeStagingRequest {
                staging_name: &ingest.staging_name,
                capability_token: &request.capability_token,
                expected_token_hash: &ingest.capability_token_hash,
                declared_bytes: byte_count,
                declared_sha256: &request.sha256,
                maximum_bytes: ingest.maximum_bytes,
                now,
                expires_at: ingest.expires_at,
            })
            .and_then(|finalized| {
                self.artifacts.assign_to_conversation(
                    finalized,
                    &ingest.conversation_id,
                    ingest.label.as_deref(),
                    &ingest.media_type,
                    now,
                )
            }) {
            Ok(finalized) => finalized,
            Err(_) => {
                let _ = self.store.release_artifact_ingest(&ingest.id, now);
                return Err(content_failure("Exec could not verify local output.", true));
            }
        };
        let artifact_id = self
            .store
            .finish_artifact_ingest(&ingest, &finalized.artifact, true, now)
            .map_err(|_| content_failure("Exec could not save local output.", true))?;
        crate::event_sink::emit(
            self.events.as_ref(),
            EventScope::Everyone,
            HARNESS_RESYNCHRONISE,
            ingest.conversation_id.clone(),
        );
        Ok(content_finalized(
            request.session_id,
            request.artifact_stream_key,
            Some(artifact_id),
            request.byte_count,
            true,
        ))
    }
}
