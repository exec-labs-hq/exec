use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::{recompute_output_disposition, LedgerError, Store};
use super::mutation::upsert_content_block_in_transaction;
use super::projection::decode_content_block;
use super::types::{BlockUpsertResult, ContentBlockMutation, LedgerContentBlock};

impl Store {
    pub fn upsert_content_block(
        &self,
        mutation: ContentBlockMutation<'_>,
    ) -> Result<BlockUpsertResult, LedgerError> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = upsert_content_block_in_transaction(&transaction, &mutation)?;
        let turn_id: Option<String> = transaction
            .query_row(
                "SELECT turn_id FROM conversation_items WHERE id=?1",
                [mutation.conversation_item_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(turn_id) = turn_id.as_deref() {
            recompute_output_disposition(&transaction, turn_id)?;
        }
        transaction.commit()?;
        Ok(result)
    }

    pub fn content_blocks_page(
        &self,
        user_id: &str,
        item_id: &str,
        after_ordinal: i64,
        limit: i64,
    ) -> Result<(Vec<LedgerContentBlock>, bool), LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let limit = limit.clamp(1, 64);
        let mut statement = guard.prepare(
            "SELECT block.id,block.block_key,block.ordinal,block.content_model_version, \
                    block.semantic_type,block.relation,block.label,block.media_type,block.revision, \
                    block.storage_kind,block.inline_text,block.inline_json,block.reference_json, \
                    block.artifact_id,block.metadata_json,block.complete,block.content_sha256,block.byte_count \
             FROM conversation_item_content_blocks AS block \
             JOIN conversation_items AS item ON item.id=block.conversation_item_id \
             WHERE block.conversation_item_id=?1 AND item.user_id=?2 AND item.deleted_at IS NULL \
               AND block.ordinal>?3 \
             ORDER BY block.ordinal,block.id LIMIT ?4",
        )?;
        let mut blocks = statement
            .query_map(params![item_id, user_id, after_ordinal, limit + 1], |row| {
                decode_content_block(row, 0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let has_more = blocks.len() > limit as usize;
        blocks.truncate(limit as usize);
        Ok((blocks, has_more))
    }
}
