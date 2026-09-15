use rusqlite::{params, OptionalExtension};

use super::super::LedgerError;
use super::artifacts::{replace_artifact_link, synchronize_artifact_links};
use super::persistence::{read_existing_block, same_payload};
use super::types::{BlockUpsertResult, ContentBlockMutation};
use super::validation::{prepare_block, validate_mutation};

pub fn upsert_content_block_in_transaction(
    transaction: &rusqlite::Transaction<'_>,
    mutation: &ContentBlockMutation<'_>,
) -> Result<BlockUpsertResult, LedgerError> {
    validate_mutation(mutation)?;
    let (conversation_id, owner, turn_id): (String, String, Option<String>) = transaction
        .query_row(
            "SELECT item.conversation_id,item.user_id,item.turn_id \
                 FROM conversation_items AS item \
                 WHERE item.id=?1 AND item.deleted_at IS NULL",
            [mutation.conversation_item_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| LedgerError::InvalidEvent("content block owner item is missing".into()))?;
    if owner != mutation.user_id {
        return Err(LedgerError::NotOwned);
    }
    let prepared = prepare_block(transaction, mutation)?;
    let existing = read_existing_block(
        transaction,
        mutation.conversation_item_id,
        mutation.block_key,
    )?;
    let result = match existing {
        None => {
            transaction.execute(
                    "INSERT INTO conversation_item_content_blocks( \
                       id,user_id,conversation_item_id,block_key,ordinal,content_model_version, \
                       semantic_type,relation,label,media_type,revision,storage_kind,inline_text, \
                       inline_json,reference_json,artifact_id,pending_artifact_stream_key,metadata_json,complete,content_sha256, \
                       byte_count,created_at,updated_at \
                     ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?22)",
                    params![
                        mutation.id,
                        mutation.user_id,
                        mutation.conversation_item_id,
                        mutation.block_key,
                        mutation.ordinal,
                        mutation.content_model_version,
                        mutation.semantic_type,
                        mutation.relation,
                        mutation.label,
                        mutation.media_type,
                        mutation.revision,
                        prepared.storage_kind,
                        prepared.inline_text,
                        prepared.inline_json,
                        prepared.reference_json,
                        prepared.artifact_id,
                        prepared.pending_artifact_stream_key,
                        prepared.metadata_json,
                        mutation.complete as i64,
                        prepared.content_sha256,
                        prepared.byte_count,
                        mutation.now,
                    ],
                )?;
            replace_artifact_link(transaction, mutation)?;
            BlockUpsertResult::Inserted
        }
        Some(existing) if mutation.revision < existing.revision => BlockUpsertResult::Stale,
        Some(existing) if mutation.revision == existing.revision => {
            if same_payload(&existing, mutation, &prepared) {
                BlockUpsertResult::Duplicate
            } else {
                if let Some(turn_id) = turn_id.as_deref() {
                    transaction.execute(
                            "UPDATE conversation_turns SET integrity_state='incomplete', \
                               integrity_code='content_block_conflict',entity_version=entity_version+1 \
                             WHERE id=?1 AND conversation_id=?2",
                            params![turn_id, conversation_id],
                        )?;
                }
                BlockUpsertResult::ConflictKeptCurrent
            }
        }
        Some(existing) => {
            if existing.id != mutation.id || existing.ordinal != mutation.ordinal {
                return Err(LedgerError::InvalidEvent(
                    "higher content block revision changed immutable identity".into(),
                ));
            }
            if prepared.pending_artifact_stream_key.is_some()
                && existing.storage_kind == "artifact"
                && existing.artifact_id.is_some()
            {
                transaction.execute(
                    "UPDATE conversation_item_content_blocks SET \
                       content_model_version=?1,semantic_type=?2,relation=?3,label=?4,media_type=?5, \
                       revision=?6,pending_artifact_stream_key=?7,metadata_json=?8,updated_at=?9 \
                     WHERE id=?10 AND conversation_item_id=?11",
                    params![
                        mutation.content_model_version,
                        mutation.semantic_type,
                        mutation.relation,
                        mutation.label,
                        mutation.media_type,
                        mutation.revision,
                        prepared.pending_artifact_stream_key,
                        prepared.metadata_json,
                        mutation.now,
                        mutation.id,
                        mutation.conversation_item_id,
                    ],
                )?;
            } else {
                transaction.execute(
                    "UPDATE conversation_item_content_blocks SET \
                       content_model_version=?1,semantic_type=?2,relation=?3,label=?4,media_type=?5, \
                       revision=?6,storage_kind=?7,inline_text=?8,inline_json=?9,reference_json=?10, \
                       artifact_id=?11,pending_artifact_stream_key=?12,metadata_json=?13,complete=?14,content_sha256=?15,byte_count=?16, \
                       updated_at=?17 WHERE id=?18 AND conversation_item_id=?19",
                    params![
                        mutation.content_model_version,
                        mutation.semantic_type,
                        mutation.relation,
                        mutation.label,
                        mutation.media_type,
                        mutation.revision,
                        prepared.storage_kind,
                        prepared.inline_text,
                        prepared.inline_json,
                        prepared.reference_json,
                        prepared.artifact_id,
                        prepared.pending_artifact_stream_key,
                        prepared.metadata_json,
                        mutation.complete as i64,
                        prepared.content_sha256,
                        prepared.byte_count,
                        mutation.now,
                        mutation.id,
                        mutation.conversation_item_id,
                    ],
                )?;
            }
            replace_artifact_link(transaction, mutation)?;
            BlockUpsertResult::Updated
        }
    };
    Ok(result)
}

pub fn finalize_pending_block_in_transaction(
    transaction: &rusqlite::Transaction<'_>,
    mutation: &ContentBlockMutation<'_>,
    artifact_stream_key: &str,
) -> Result<BlockUpsertResult, LedgerError> {
    validate_mutation(mutation)?;
    let owner: String = transaction
        .query_row(
            "SELECT user_id FROM conversation_items WHERE id=?1 AND deleted_at IS NULL",
            [mutation.conversation_item_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| LedgerError::InvalidEvent("content block owner item is missing".into()))?;
    if owner != mutation.user_id {
        return Err(LedgerError::NotOwned);
    }
    let prepared = prepare_block(transaction, mutation)?;
    let existing = read_existing_block(
        transaction,
        mutation.conversation_item_id,
        mutation.block_key,
    )?
    .ok_or_else(|| LedgerError::InvalidEvent("artifact placeholder is missing".into()))?;
    if existing.id != mutation.id
        || existing.ordinal != mutation.ordinal
        || existing.revision != mutation.revision
    {
        return Err(LedgerError::InvalidEvent(
            "artifact finalization changed immutable block identity".into(),
        ));
    }
    if existing.pending_artifact_stream_key.is_none()
        && same_payload(&existing, mutation, &prepared)
    {
        return Ok(BlockUpsertResult::Duplicate);
    }
    if existing.storage_kind != "artifact"
        || existing.pending_artifact_stream_key.as_deref() != Some(artifact_stream_key)
    {
        return Err(LedgerError::InvalidEvent(
            "artifact block is not awaiting finalization".into(),
        ));
    }
    transaction.execute(
        "UPDATE conversation_item_content_blocks SET \
           content_model_version=?1,semantic_type=?2,relation=?3,label=?4,media_type=?5, \
           storage_kind=?6,inline_text=?7,inline_json=?8,reference_json=?9,artifact_id=?10, \
           pending_artifact_stream_key=NULL,metadata_json=?11,complete=?12,content_sha256=?13,byte_count=?14,updated_at=?15 \
         WHERE id=?16 AND conversation_item_id=?17",
        params![
            mutation.content_model_version,
            mutation.semantic_type,
            mutation.relation,
            mutation.label,
            mutation.media_type,
            prepared.storage_kind,
            prepared.inline_text,
            prepared.inline_json,
            prepared.reference_json,
            prepared.artifact_id,
            prepared.metadata_json,
            mutation.complete as i64,
            prepared.content_sha256,
            prepared.byte_count,
            mutation.now,
            mutation.id,
            mutation.conversation_item_id,
        ],
    )?;
    synchronize_artifact_links(transaction, mutation.conversation_item_id, mutation.now)?;
    Ok(BlockUpsertResult::Updated)
}
