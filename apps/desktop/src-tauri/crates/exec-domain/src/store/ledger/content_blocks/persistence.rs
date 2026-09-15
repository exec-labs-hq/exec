use rusqlite::{params, OptionalExtension};

use super::super::LedgerError;
use super::types::{ContentBlockMutation, ExistingBlock, PreparedBlock};

pub fn read_existing_block(
    transaction: &rusqlite::Transaction<'_>,
    item_id: &str,
    block_key: &str,
) -> Result<Option<ExistingBlock>, LedgerError> {
    transaction
        .query_row(
            "SELECT id,ordinal,revision,content_model_version,semantic_type,relation,label,media_type, \
                    storage_kind,inline_text,inline_json,reference_json,artifact_id,metadata_json, \
                    pending_artifact_stream_key,complete,content_sha256,byte_count \
             FROM conversation_item_content_blocks \
             WHERE conversation_item_id=?1 AND block_key=?2",
            params![item_id, block_key],
            |row| {
                Ok(ExistingBlock {
                    id: row.get(0)?,
                    ordinal: row.get(1)?,
                    revision: row.get(2)?,
                    content_model_version: row.get(3)?,
                    semantic_type: row.get(4)?,
                    relation: row.get(5)?,
                    label: row.get(6)?,
                    media_type: row.get(7)?,
                    storage_kind: row.get(8)?,
                    inline_text: row.get(9)?,
                    inline_json: row.get(10)?,
                    reference_json: row.get(11)?,
                    artifact_id: row.get(12)?,
                    metadata_json: row.get(13)?,
                    pending_artifact_stream_key: row.get(14)?,
                    complete: row.get::<_, i64>(15)? == 1,
                    content_sha256: row.get(16)?,
                    byte_count: row.get(17)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
}

pub fn same_payload(
    existing: &ExistingBlock,
    mutation: &ContentBlockMutation<'_>,
    prepared: &PreparedBlock,
) -> bool {
    let identity_matches = existing.ordinal == mutation.ordinal
        && existing.content_model_version == mutation.content_model_version
        && existing.semantic_type == mutation.semantic_type
        && existing.relation.as_deref() == mutation.relation
        && existing.label.as_deref() == mutation.label
        && existing.media_type.as_deref() == mutation.media_type
        && existing.metadata_json == prepared.metadata_json;
    if !identity_matches {
        return false;
    }
    if prepared.storage_kind == "artifact" && prepared.artifact_id.is_none() && !mutation.complete {
        return existing.storage_kind == "artifact"
            && existing
                .pending_artifact_stream_key
                .as_deref()
                .is_none_or(|stream_key| {
                    Some(stream_key) == prepared.pending_artifact_stream_key.as_deref()
                });
    }
    existing.storage_kind == prepared.storage_kind
        && existing.inline_text == prepared.inline_text
        && existing.inline_json == prepared.inline_json
        && existing.reference_json == prepared.reference_json
        && existing.artifact_id == prepared.artifact_id
        && existing.pending_artifact_stream_key == prepared.pending_artifact_stream_key
        && existing.complete == mutation.complete
        && existing.content_sha256 == prepared.content_sha256
        && existing.byte_count == prepared.byte_count
}
