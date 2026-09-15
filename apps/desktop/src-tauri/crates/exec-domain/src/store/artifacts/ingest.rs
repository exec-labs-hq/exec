use rusqlite::{params, OptionalExtension};

use super::super::Store;
use super::queries::artifact_ingest_from_row;
use super::{ArtifactIngestRecord, FinalizedArtifactIngest, NewArtifactIngest};

impl Store {
    pub fn finalized_artifact_ingest(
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

    pub fn begin_artifact_ingest(&self, ingest: NewArtifactIngest<'_>) -> Result<(), String> {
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

    pub fn artifact_ingest(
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

    pub fn claim_artifact_ingest(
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

    pub fn claim_artifact_ingest_for_recovery(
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

    pub fn release_artifact_ingest(&self, ingest_id: &str, now: i64) -> Result<(), String> {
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
}
