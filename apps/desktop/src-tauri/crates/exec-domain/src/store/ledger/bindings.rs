use super::*;

impl Store {
    /// Session ids that are eligible for passive Host retirement.
    ///
    /// This is deliberately a bounded durable pre-filter, not the final
    /// decision. The runtime intersects it with this Host epoch and checks the
    /// in-memory active-turn and child-liveness registries immediately before
    /// asking the Host to close anything.
    pub(crate) fn idle_harness_session_ids(
        &self,
        user_id: &str,
        idle_before: i64,
        limit: i64,
    ) -> Result<Vec<String>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(
            "SELECT conversation.id \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             WHERE conversation.user_id = ?1 \
               AND conversation.deleted_at IS NULL \
               AND conversation.archived_at IS NULL \
               AND conversation.binding_state = 'active' \
               AND conversation.native_session_id IS NOT NULL \
               AND conversation.state IN ('ready', 'idle') \
               AND conversation.updated_at <= ?2 \
               AND thread.user_id = ?1 \
               AND thread.deleted_at IS NULL \
               AND thread.state = 'active' \
               AND NOT EXISTS( \
                   SELECT 1 FROM conversation_turns AS turn \
                   WHERE turn.conversation_id = conversation.id \
                     AND turn.terminal_state IS NULL \
               ) \
             ORDER BY conversation.updated_at ASC, conversation.id ASC \
             LIMIT ?3",
        )?;
        let session_ids = statement
            .query_map(params![user_id, idle_before, limit.clamp(1, 64)], |row| {
                row.get(0)
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(Into::into);
        session_ids
    }

    pub fn conversation_turns_for_window(
        &self,
        user_id: &str,
        conversation_id: &str,
        items: &[LedgerItem],
    ) -> Result<Vec<LedgerTurn>, LedgerError> {
        let Some(oldest) = items.first().map(|item| item.sequence) else {
            return Ok(Vec::new());
        };
        let newest = items.last().map(|item| item.sequence).unwrap_or(oldest);
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        conversation_turns_for_window_from_connection(
            &guard,
            user_id,
            conversation_id,
            oldest,
            newest,
        )
    }

    pub fn conversation_binding(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<ConversationBinding>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        conversation_binding_from_connection(&guard, user_id, conversation_id)
    }

    /// Binding for reading history, with archived Task history flagged read-only.
    /// Never use this to admit new work: execution uses `active_conversation_binding`.
    pub fn conversation_history_binding(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<(ConversationBinding, bool)>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        conversation_history_binding_from_connection(&guard, user_id, conversation_id)
    }

    /// Resolve a binding only while its thread is still eligible for new work.
    /// Archive close uses the broader binding lookup after changing the thread
    /// to `archiving`; every execution path uses this admission-aware lookup.
    pub fn active_conversation_binding(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<ConversationBinding>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        guard
            .query_row(
                "SELECT conversation.id, conversation.thread_id, conversation.title, \
                        conversation.harness_id, conversation.native_session_id, \
                        conversation.selected_model_id, conversation.adapter_version, \
                        conversation.transcript_protocol, conversation.state, \
                        conversation.last_sequence, conversation.created_at, \
                        conversation.updated_at \
                 FROM conversations AS conversation \
                 JOIN threads AS thread ON thread.id = conversation.thread_id \
                 WHERE conversation.id = ?1 AND conversation.user_id = ?2 \
                   AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL \
                   AND thread.user_id = ?2 AND thread.deleted_at IS NULL \
                   AND thread.state = 'active'",
                params![conversation_id, user_id],
                binding_from_row,
            )
            .optional()
            .map_err(Into::into)
    }

    /// List every live conversation owned by one thread. Archive callers use
    /// this only after the thread is no longer admissible for new work, then
    /// close each returned session before removing its execution directory.
    pub fn conversation_ids_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Vec<String>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(
            "SELECT conversation.id \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             WHERE conversation.thread_id = ?1 AND conversation.user_id = ?2 \
               AND conversation.deleted_at IS NULL \
               AND thread.user_id = ?2 AND thread.deleted_at IS NULL \
             ORDER BY conversation.id ASC",
        )?;
        let conversation_ids = statement
            .query_map(params![thread_id, user_id], |row| row.get(0))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(Into::into);
        conversation_ids
    }

    /// Archive one standalone Task without deleting its shared Task scope or
    /// transcript history. Archive and deletion deliberately have separate
    /// markers so lifecycle retention cannot physically purge an archive.
    pub fn archive_task_conversation(
        &self,
        user_id: &str,
        conversation_id: &str,
        now: i64,
    ) -> Result<(), LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let thread_id: Option<String> = transaction
            .query_row(
                &format!(
                    "SELECT thread.id \
                 FROM conversations AS conversation \
                 JOIN threads AS thread ON thread.id = conversation.thread_id \
                 WHERE conversation.id = ?1 AND conversation.user_id = ?2 \
                   AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL \
                   AND thread.user_id = ?2 AND thread.kind = 'task' \
                   AND thread.state = 'active' AND thread.deleted_at IS NULL \
                   AND {}",
                    crate::store::tasks::VISIBLE_TASK_CONVERSATION_SQL
                ),
                params![conversation_id, user_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(thread_id) = thread_id else {
            return Err(LedgerError::UnknownConversation);
        };
        if !crate::store::orchestration::personal_archive_ready(
            &transaction,
            user_id,
            conversation_id,
        )
        .map_err(LedgerError::Database)?
        {
            return Err(LedgerError::Database("Task work is still stopping.".into()));
        }
        let changed = transaction.execute(
            "UPDATE conversations SET archived_at = ?1, state = 'closed', updated_at = ?1, \
                 entity_version = entity_version + 1 \
             WHERE id = ?2 AND user_id = ?3 AND deleted_at IS NULL AND archived_at IS NULL",
            params![now, conversation_id, user_id],
        )?;
        if changed != 1 {
            return Err(LedgerError::UnknownConversation);
        }
        transaction.execute(
            "UPDATE threads SET last_active_conversation_id = NULL \
             WHERE id = ?1 AND user_id = ?2 AND last_active_conversation_id = ?3",
            params![thread_id, user_id, conversation_id],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn conversation_binding_for_host(
        &self,
        conversation_id: &str,
    ) -> Result<Option<HostConversation>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        guard
            .query_row(
                "SELECT user_id FROM conversations \
                 WHERE id = ?1 AND deleted_at IS NULL AND archived_at IS NULL",
                params![conversation_id],
                |row| {
                    Ok(HostConversation {
                        user_id: row.get(0)?,
                    })
                },
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn latest_open_turn_id(
        &self,
        conversation_id: &str,
    ) -> Result<Option<String>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        guard
            .query_row(
                "SELECT id FROM conversation_turns \
                 WHERE conversation_id = ?1 AND terminal_state IS NULL \
                 ORDER BY ordinal DESC LIMIT 1",
                params![conversation_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn turn_id_for_native_id(
        &self,
        conversation_id: &str,
        native_turn_id: &str,
    ) -> Result<Option<String>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        guard
            .query_row(
                "SELECT id FROM conversation_turns \
                 WHERE conversation_id = ?1 AND native_turn_id = ?2",
                params![conversation_id, native_turn_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(Into::into)
    }

    /// A user message opens the turn before the harness can announce its native
    /// turn id. Bind that id exactly once when the `started` event arrives.
    pub fn bind_native_turn_to_open_turn(
        &self,
        conversation_id: &str,
        native_turn_id: &str,
    ) -> Result<Option<String>, LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let existing: Option<String> = transaction
            .query_row(
                "SELECT id FROM conversation_turns \
                 WHERE conversation_id = ?1 AND native_turn_id = ?2",
                params![conversation_id, native_turn_id],
                |row| row.get(0),
            )
            .optional()?;
        if existing.is_some() {
            transaction.commit()?;
            return Ok(existing);
        }

        let candidate: Option<String> = transaction
            .query_row(
                "SELECT id FROM conversation_turns \
                 WHERE conversation_id = ?1 AND native_turn_id IS NULL AND terminal_state IS NULL \
                 ORDER BY ordinal ASC LIMIT 1",
                params![conversation_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(turn_id) = candidate.as_deref() {
            transaction.execute(
                "UPDATE conversation_turns SET native_turn_id = ?1, entity_version = entity_version + 1 \
                 WHERE id = ?2",
                params![native_turn_id, turn_id],
            )?;
        }
        transaction.commit()?;
        Ok(candidate)
    }
}
