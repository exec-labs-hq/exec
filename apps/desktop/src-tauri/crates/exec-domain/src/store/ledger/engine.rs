//! Atomic, durable in-place coding agent/model switching for project conversations.
use uuid::Uuid;

use super::*;

impl Store {
    /// Switch a project conversation's coding agent or model in place without
    /// replacing the conversation or losing prior transcript items.
    ///
    /// Caller owns the attachment gate, thread admission, and send claim, and
    /// has already closed any live native attachment.
    pub fn update_conversation_engine(
        &self,
        user_id: &str,
        conversation_id: &str,
        harness_id: &str,
        model_id: Option<&str>,
        now: i64,
    ) -> Result<ConversationBinding, LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let tx = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current: Option<(String, Option<String>, i64)> = tx
            .query_row(
                "SELECT conversation.harness_id, conversation.selected_model_id, \
                        conversation.last_sequence \
                 FROM conversations AS conversation \
                 JOIN threads AS thread ON thread.id = conversation.thread_id \
                 WHERE conversation.id = ?1 \
                   AND conversation.user_id = ?2 \
                   AND conversation.purpose IS NULL \
                   AND conversation.deleted_at IS NULL \
                   AND conversation.archived_at IS NULL \
                   AND thread.user_id = ?2 \
                   AND thread.kind = 'repository' \
                   AND thread.loop_id IS NULL \
                   AND thread.state = 'active' \
                   AND thread.deleted_at IS NULL \
                   AND NOT EXISTS( \
                     SELECT 1 FROM orchestration_worker_attempts AS a \
                     JOIN orchestration_workers AS w ON w.id = a.worker_id \
                     JOIN runs AS r ON r.id = w.run_id \
                     WHERE a.child_conversation_id = conversation.id \
                       AND (w.parent_worker_id IS NOT NULL OR r.trigger <> 'chat') \
                   ) \
                   AND NOT EXISTS( \
                     SELECT 1 FROM runs AS r \
                     WHERE r.parent_conversation_id = conversation.id \
                       AND r.trigger <> 'chat' \
                   )",
                params![conversation_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((current_harness, current_model, current_last_sequence)) = current else {
            return Err(LedgerError::UnknownConversation);
        };
        if current_harness == harness_id && current_model.as_deref() == model_id {
            let binding = conversation_binding_from_connection(&tx, user_id, conversation_id)?
                .ok_or(LedgerError::UnknownConversation)?;
            tx.commit()?;
            return Ok(binding);
        }
        let context_seq: i64 = tx.query_row(
            "SELECT COALESCE(MAX(sequence), 0) FROM conversation_items WHERE conversation_id = ?1",
            params![conversation_id],
            |row| row.get(0),
        )?;
        let next_seq = context_seq.max(current_last_sequence) + 1;
        let changed = tx.execute(
            "UPDATE conversations \
             SET harness_id = ?1, \
                 selected_model_id = ?2, \
                 native_session_id = NULL, \
                 adapter_version = NULL, \
                 state = 'idle', \
                 binding_generation = binding_generation + 1, \
                 entity_version = entity_version + 1, \
                 last_sequence = ?3, \
                 updated_at = ?4 \
             WHERE id = ?5 AND user_id = ?6 AND purpose IS NULL \
               AND deleted_at IS NULL AND archived_at IS NULL",
            params![
                harness_id,
                model_id,
                next_seq,
                now,
                conversation_id,
                user_id
            ],
        )?;
        if changed != 1 {
            return Err(LedgerError::UnknownConversation);
        }
        let payload_json = serde_json::json!({
            "kind": "engine_changed",
            "harnessId": harness_id,
            "modelId": model_id,
            "contextSequence": context_seq,
        })
        .to_string();
        let content_sha256 = content_hash(&payload_json);
        let item_id = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO conversation_items( \
               id, conversation_id, user_id, sequence, source, kind, \
               content_origin, rights_basis, payload_json, content_sha256, created_at \
             ) VALUES(?1, ?2, ?3, ?4, 'host', 'state', 'system_generated', \
               'system_generated', ?5, ?6, ?7)",
            params![
                item_id,
                conversation_id,
                user_id,
                next_seq,
                payload_json,
                content_sha256,
                now
            ],
        )?;
        let binding = conversation_binding_from_connection(&tx, user_id, conversation_id)?
            .ok_or(LedgerError::UnknownConversation)?;
        tx.commit()?;
        Ok(binding)
    }
}
