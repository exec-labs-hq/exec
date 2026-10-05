use std::path::PathBuf;

use rusqlite::{params, OptionalExtension};

use super::super::Store;
use super::{ArtifactIngestRecord, ArtifactReadIdentity, ItemArtifactSummary};

impl Store {
    pub fn open_artifact_ingests(&self) -> Result<Vec<ArtifactIngestRecord>, String> {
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

    pub fn artifact_for_range_read(
        &self,
        user_id: &str,
        artifact_id: &str,
    ) -> Result<Option<ArtifactReadIdentity>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        connection
            .query_row(
                "SELECT object.conversation_id,object.sha256,object.byte_count,object.storage_path,object.media_type \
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
                        media_type: row.get(4)?,
                    })
                },
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    pub fn item_artifacts(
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

pub fn artifact_ingest_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ArtifactIngestRecord> {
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
