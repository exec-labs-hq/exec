use super::*;

impl Store {
    /// Create a harness-bound conversation in `creating` state.
    ///
    /// The binding exists before the native session does, so a crash between the
    /// two leaves a conversation the user can see and recover rather than a
    /// native session nothing points at.
    pub fn create_conversation_binding(
        &self,
        binding: NewConversationBinding<'_>,
    ) -> Result<(), LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let thread_owner: Option<String> = transaction
            .query_row(
                "SELECT user_id FROM threads \
                 WHERE id = ?1 AND deleted_at IS NULL AND state = 'active'",
                params![binding.thread_id],
                |row| row.get(0),
            )
            .optional()?;
        match thread_owner {
            None => return Err(LedgerError::UnknownConversation),
            Some(owner) if owner != binding.user_id => return Err(LedgerError::NotOwned),
            Some(_) => {}
        }

        transaction.execute(
            "INSERT INTO conversations( \
               id, thread_id, user_id, title, created_at, updated_at, \
               harness_id, selected_model_id, adapter_version, transcript_protocol, \
               state, title_source \
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8, ?9, 'creating', ?10)",
            params![
                binding.id,
                binding.thread_id,
                binding.user_id,
                binding.title,
                binding.now,
                binding.harness_id,
                binding.selected_model_id,
                binding.adapter_version,
                binding.transcript_protocol,
                binding.title_source,
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    /// Record the native session a conversation is bound to and mark it ready.
    ///
    /// The harness identity is never touched here: a conversation is bound to one
    /// harness for life.
    ///
    /// A successful bind is also what lifts an earlier quarantine. `binding_state`
    /// is set by [`Self::quarantine_host_conversation`] and this is the only place
    /// that clears it, so the column always describes the live binding rather than
    /// the worst thing that ever happened to the conversation.
    pub fn bind_native_session(&self, binding: BindNativeSession<'_>) -> Result<(), LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let changed = guard.execute(
            "UPDATE conversations SET \
               native_session_id = ?1, \
               selected_model_id = COALESCE(?2, selected_model_id), \
               adapter_version = COALESCE(?3, adapter_version), \
               binding_generation = ?4, \
               terminal_assistant_contract = ?5, \
               native_reconciliation = ?6, \
               state = 'ready', \
               binding_state = 'active', \
               updated_at = ?7, \
               entity_version = entity_version + 1 \
             WHERE id = ?8 AND user_id = ?9 AND deleted_at IS NULL AND archived_at IS NULL \
               AND EXISTS(SELECT 1 FROM threads WHERE id = conversations.thread_id \
                          AND state = 'active' AND deleted_at IS NULL)",
            params![
                binding.native_session_id,
                binding.selected_model_id,
                binding.adapter_version,
                binding.binding_generation,
                binding.terminal_assistant_contract,
                binding.native_reconciliation,
                binding.now,
                binding.conversation_id,
                binding.user_id
            ],
        )?;
        if changed == 0 {
            return Err(LedgerError::UnknownConversation);
        }
        Ok(())
    }

    pub fn set_conversation_state(
        &self,
        user_id: &str,
        conversation_id: &str,
        state: ConversationState,
        now: i64,
    ) -> Result<(), LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let changed = guard.execute(
            "UPDATE conversations SET state = ?1, updated_at = ?2, \
               failed_at_ms = CASE WHEN ?1 = 'failed' AND state <> 'failed' \
                 THEN ?2 * 1000 ELSE failed_at_ms END, \
               entity_version = entity_version + 1 \
             WHERE id = ?3 AND user_id = ?4 AND deleted_at IS NULL",
            params![state.as_str(), now, conversation_id, user_id],
        )?;
        if changed == 0 {
            return Err(LedgerError::UnknownConversation);
        }
        Ok(())
    }

    /// Save a person-chosen title without changing the conversation's harness
    /// or execution state. `title_source = 'user'` prevents a later generated
    /// first-message label from overwriting the person's explicit choice.
    pub fn set_conversation_user_title(
        &self,
        user_id: &str,
        conversation_id: &str,
        title: &str,
    ) -> Result<(), LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let changed = guard.execute(
            "UPDATE conversations SET title = ?1, title_source = 'user', \
               entity_version = entity_version + 1 \
             WHERE id = ?2 AND user_id = ?3 AND deleted_at IS NULL AND archived_at IS NULL \
               AND EXISTS(SELECT 1 FROM threads WHERE id = conversations.thread_id \
                          AND user_id = ?3 AND state = 'active' AND deleted_at IS NULL)",
            params![title, conversation_id, user_id],
        )?;
        if changed == 0 {
            return Err(LedgerError::UnknownConversation);
        }
        Ok(())
    }

    /// Repair a stale failed state after the current Host confirms that its
    /// attachment remains live. The `state = 'failed'` predicate prevents this
    /// best-effort repair from overwriting a newer durable phase update.
    pub fn repair_failed_conversation_state(
        &self,
        user_id: &str,
        conversation_id: &str,
        state: ConversationState,
        now: i64,
    ) -> Result<bool, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let changed = guard.execute(
            "UPDATE conversations SET state = ?1, updated_at = ?2, \
               entity_version = entity_version + 1 \
             WHERE id = ?3 AND user_id = ?4 AND deleted_at IS NULL AND state = 'failed'",
            params![state.as_str(), now, conversation_id, user_id],
        )?;
        Ok(changed == 1)
    }

    /// Mark a Host-addressed conversation failed without trusting the child to
    /// supply an owner identity.
    pub fn mark_host_conversation_failed(
        &self,
        conversation_id: &str,
        now: i64,
    ) -> Result<(), LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let changed = guard.execute(
            "UPDATE conversations SET state = 'failed', updated_at = ?1, \
               failed_at_ms = CASE WHEN state <> 'failed' THEN ?1 * 1000 ELSE failed_at_ms END, \
               entity_version = entity_version + 1 \
             WHERE id = ?2 AND deleted_at IS NULL",
            params![now, conversation_id],
        )?;
        if changed == 0 {
            return Err(LedgerError::UnknownConversation);
        }
        Ok(())
    }

    /// Quarantine one binding and make its active turn visibly incomplete in
    /// the same transaction. Committed transcript rows remain readable.
    pub fn quarantine_host_conversation(
        &self,
        conversation_id: &str,
        exec_turn_id: Option<&str>,
        diagnostic: QuarantineDiagnostic<'_>,
        now: i64,
    ) -> Result<(), LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction()?;
        let changed = transaction.execute(
            "UPDATE conversations SET state='failed', binding_state='quarantined', updated_at=?1, \
               failed_at_ms=CASE WHEN state<>'failed' THEN ?1*1000 ELSE failed_at_ms END, \
               entity_version=entity_version+1 WHERE id=?2 AND deleted_at IS NULL",
            params![now, conversation_id],
        )?;
        if changed == 0 {
            return Err(LedgerError::UnknownConversation);
        }
        if let Some(turn_id) = exec_turn_id {
            transaction.execute(
                "UPDATE conversation_turns SET integrity_state='incomplete', \
                   integrity_code='host_session_quarantined', \
                   integrity_category=?3, integrity_event_id=?4, integrity_detail=?5, \
                   entity_version=entity_version+1 \
                 WHERE id=?1 AND conversation_id=?2",
                params![
                    turn_id,
                    conversation_id,
                    diagnostic.category,
                    diagnostic.event_id,
                    diagnostic.detail,
                ],
            )?;
        }
        transaction.commit()?;
        Ok(())
    }

    /// Settle only the active turn as failed due to a turn-local fault, leaving
    /// the conversation and binding alive and healthy for continued interaction.
    pub fn fail_host_turn(
        &self,
        conversation_id: &str,
        exec_turn_id: Option<&str>,
        diagnostic: QuarantineDiagnostic<'_>,
        now: i64,
    ) -> Result<(), LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction()?;
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?1 AND deleted_at IS NULL)",
            params![conversation_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(LedgerError::UnknownConversation);
        }
        let target_turn_id: Option<String> = match exec_turn_id {
            Some(id) => Some(id.to_owned()),
            None => transaction
                .query_row(
                    "SELECT id FROM conversation_turns \
                     WHERE conversation_id=?1 AND terminal_state IS NULL \
                     ORDER BY ordinal DESC, rowid DESC LIMIT 1",
                    params![conversation_id],
                    |row| row.get(0),
                )
                .optional()?,
        };
        if let Some(turn_id) = target_turn_id.as_deref() {
            transaction.execute(
                "UPDATE conversation_turns SET \
                   terminal_state=COALESCE(terminal_state, 'failed'), \
                   terminal_source_key=COALESCE(terminal_source_key, ?6), \
                   settled_at=COALESCE(settled_at, ?7), \
                   completed_at=COALESCE(completed_at, ?7), \
                   integrity_state='incomplete', \
                   integrity_code='host_session_quarantined', \
                   integrity_category=?3, integrity_event_id=?4, integrity_detail=?5, \
                   entity_version=entity_version+1 \
                 WHERE id=?1 AND conversation_id=?2",
                params![
                    turn_id,
                    conversation_id,
                    diagnostic.category,
                    diagnostic.event_id,
                    diagnostic.detail,
                    format!("exec-local:{turn_id}"),
                    now,
                ],
            )?;
            super::output::recompute_output_disposition(&transaction, turn_id)?;
        }
        transaction.commit()?;
        Ok(())
    }
}
