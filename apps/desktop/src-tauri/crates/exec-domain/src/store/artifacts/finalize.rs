use rusqlite::{params, OptionalExtension};

use super::super::ledger::content_blocks::{
    finalize_pending_block_in_transaction, ContentBlockMutation, ContentBlockStorage, SafeTarget,
};
use super::super::Store;
use super::helpers::sha256;
use super::{ArtifactIngestRecord, StoredArtifact};

impl Store {
    pub fn finish_artifact_ingest(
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
        let block_id = super::super::ledger::content_block_id(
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
        super::super::ledger::recompute_output_disposition(&transaction, &ingest.turn_id)
            .map_err(|error| error.to_string())?;
        transaction.commit().map_err(|error| error.to_string())?;
        Ok(artifact_id)
    }

    pub fn finish_unavailable_artifact_ingest(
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
        let block_id = super::super::ledger::content_block_id(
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
        super::super::ledger::recompute_output_disposition(&transaction, &ingest.turn_id)
            .map_err(|error| error.to_string())?;
        transaction.commit().map_err(|error| error.to_string())
    }
}
