//! Artifact-stream abort handling for Harness Host content.

use super::*;

impl RuntimeEventObserver {
    pub(super) fn abort_content(
        &self,
        request: super::protocol::ContentAbortRequest,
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
            .map_err(|_| content_failure("Exec could not preserve local output.", true))?
            .ok_or_else(|| content_failure("This local output is no longer available.", false))?;
        if ingest.turn_id != request.exec_turn_id {
            let _ = self.store.release_artifact_ingest(&ingest.id, now);
            return Err(content_failure(
                "This local output is no longer available.",
                false,
            ));
        }
        if !ArtifactStore::capability_matches(
            &request.capability_token,
            &ingest.capability_token_hash,
        ) {
            let _ = self.store.release_artifact_ingest(&ingest.id, now);
            return Err(content_failure(
                "This local output is no longer available.",
                false,
            ));
        }
        let finalized = match self
            .artifacts
            .abort_staging(&ingest.staging_name, ingest.maximum_bytes)
        {
            Ok(finalized) => finalized,
            Err(_) => {
                let _ = self.store.release_artifact_ingest(&ingest.id, now);
                return Err(content_failure(
                    "Exec could not preserve local output.",
                    true,
                ));
            }
        };
        let (artifact_id, byte_count) = if let Some(finalized) = finalized {
            let artifact_id = self
                .store
                .finish_artifact_ingest(&ingest, &finalized.artifact, false, now)
                .map_err(|_| content_failure("Exec could not preserve local output.", true))?;
            crate::event_sink::emit(
                self.events.as_ref(),
                EventScope::Everyone,
                HARNESS_RESYNCHRONISE,
                ingest.conversation_id.clone(),
            );
            (Some(artifact_id), finalized.artifact.byte_count as i64)
        } else {
            self.store
                .finish_unavailable_artifact_ingest(&ingest, 0, now)
                .map_err(|_| content_failure("Exec could not preserve local output.", true))?;
            (None, 0)
        };
        Ok(content_finalized(
            request.session_id,
            request.artifact_stream_key,
            artifact_id,
            byte_count,
            false,
        ))
    }
}
