use super::*;

impl Store {
    /// Open a turn at a user item boundary, returning its ordinal.
    ///
    /// Deduplicates on `native_turn_id` for the same reason items do: a resumed
    /// session may re-announce a turn it already started.
    pub fn begin_turn(&self, turn: NewTurn<'_>) -> Result<i64, LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let ordinal = begin_turn_in_transaction(&transaction, &turn)?;
        transaction.commit()?;
        Ok(ordinal)
    }

    /// Persist a user item and its owning turn in one transaction before any
    /// native harness receives the task.
    pub fn begin_user_turn(&self, input: BeginUserTurn<'_>) -> Result<i64, LedgerError> {
        self.begin_user_turn_with_attachments(input, &[])
    }

    /// Persist a user item, its owned files, and its turn in one transaction
    /// before any native harness receives the task.
    pub fn begin_user_turn_with_attachments(
        &self,
        input: BeginUserTurn<'_>,
        attachments: &[NewUserAttachment<'_>],
    ) -> Result<i64, LedgerError> {
        if input.item.id != input.turn.user_item_id
            || input.item.conversation_id != input.turn.conversation_id
            || input.item.turn_id.is_some()
        {
            return Err(LedgerError::Database(
                "user item and turn boundary do not match".into(),
            ));
        }
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        append_item_in_transaction(&transaction, &input.item)?;
        let ordinal = begin_turn_in_transaction(&transaction, &input.turn)?;
        insert_user_attachments_in_transaction(&transaction, &input.item, attachments)?;
        if ordinal == 1 {
            name_conversation_from_first_task(&transaction, &input, attachments)?;
        }
        transaction.commit()?;
        Ok(ordinal)
    }

    /// Close a turn. Idempotent: a terminal turn keeps its first outcome, so a
    /// replayed completion cannot rewrite history.
    pub fn complete_turn(
        &self,
        turn_id: &str,
        terminal_state: TurnTerminalState,
        now: i64,
    ) -> Result<(), LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = transaction.execute(
            "UPDATE conversation_turns SET lifecycle_state='finalizing',terminal_state=?1, \
               terminal_source_key=?2,settled_at=?3,completed_at=?3, \
               entity_version = entity_version + 1 \
             WHERE id=?4 AND terminal_state IS NULL",
            params![
                terminal_state.as_str(),
                format!("exec-local:{turn_id}"),
                now,
                turn_id
            ],
        )?;
        if changed == 0 {
            let exists: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM conversation_turns WHERE id = ?1)",
                params![turn_id],
                |row| row.get::<_, i64>(0).map(|found| found == 1),
            )?;
            if !exists {
                return Err(LedgerError::UnknownConversation);
            }
        }
        recompute_output_disposition(&transaction, turn_id)?;
        transaction.commit()?;
        Ok(())
    }

    /// Commit one immutable native terminal result and its derived output truth.
    pub fn settle_turn(&self, settlement: TurnSettlement<'_>) -> Result<(), LedgerError> {
        if settlement.turn_id.is_empty() || settlement.terminal_source_key.is_empty() {
            return Err(LedgerError::InvalidEvent(
                "turn settlement identity must not be empty".into(),
            ));
        }
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        settle_turn_in_transaction(&transaction, &settlement)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn turn_output_disposition(
        &self,
        turn_id: &str,
    ) -> Result<Option<OutputDisposition>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let value: Option<String> = guard
            .query_row(
                "SELECT output_disposition FROM conversation_turns WHERE id=?1",
                [turn_id],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        value
            .map(|value| {
                OutputDisposition::parse(&value).ok_or_else(|| {
                    LedgerError::Database("stored output disposition is invalid".into())
                })
            })
            .transpose()
    }

    /// Enter bounded native catch-up only for a V2 turn and a proven binding.
    pub fn begin_native_reconciliation(
        &self,
        user_id: &str,
        conversation_id: &str,
        turn_id: &str,
    ) -> Result<NativeReconciliationPlan, LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        struct NativeReconcileCandidate {
            mode: String,
            binding_generation: i64,
            contract: Option<String>,
            lifecycle_state: String,
            integrity_code: Option<String>,
            native_turn_id: Option<String>,
        }
        let candidate: Option<NativeReconcileCandidate> = transaction
            .query_row(
                "SELECT conversation.native_reconciliation,conversation.binding_generation, \
                        turn.terminal_assistant_contract, turn.lifecycle_state, turn.integrity_code, \
                        turn.native_turn_id \
                 FROM conversation_turns AS turn \
                 JOIN conversations AS conversation ON conversation.id=turn.conversation_id \
                 WHERE turn.id=?1 AND conversation.id=?2 AND conversation.user_id=?3 \
                   AND conversation.deleted_at IS NULL",
                params![turn_id, conversation_id, user_id],
                |row| {
                    Ok(NativeReconcileCandidate {
                        mode: row.get(0)?,
                        binding_generation: row.get(1)?,
                        contract: row.get(2)?,
                        lifecycle_state: row.get(3)?,
                        integrity_code: row.get(4)?,
                        native_turn_id: row.get(5)?,
                    })
                },
            )
            .optional()?;
        let Some(candidate) = candidate else {
            return Err(LedgerError::UnknownConversation);
        };
        if candidate.contract.is_none() || candidate.binding_generation <= 0 {
            return Err(LedgerError::InvalidEvent(
                "native reconciliation cannot target a legacy turn".into(),
            ));
        }
        if candidate.mode == "none" {
            return Err(LedgerError::InvalidEvent(
                "this binding has no authoritative native history".into(),
            ));
        }
        if candidate.lifecycle_state == "catching_up" {
            return Err(LedgerError::InvalidEvent(
                "turn is already awaiting native reconciliation".into(),
            ));
        }
        if candidate.integrity_code.as_deref() == Some("native_reconciliation_failed") {
            return Err(LedgerError::InvalidEvent(
                "native reconciliation was already attempted for this turn".into(),
            ));
        }
        transaction.execute(
            "UPDATE conversation_turns SET lifecycle_state='catching_up', \
               entity_version=entity_version+1 WHERE id=?1",
            [turn_id],
        )?;
        transaction.commit()?;
        Ok(NativeReconciliationPlan {
            mode: candidate.mode,
            native_turn_id: candidate.native_turn_id,
        })
    }

    pub fn turns_needing_native_reconciliation(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Vec<String>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(
            "SELECT turn.id FROM conversation_turns AS turn \
             JOIN conversations AS conversation ON conversation.id=turn.conversation_id \
             WHERE conversation.id=?1 AND conversation.user_id=?2 \
               AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL \
               AND conversation.binding_generation>0 \
               AND conversation.native_reconciliation<>'none' \
               AND (conversation.harness_id<>'codex' OR turn.native_turn_id IS NOT NULL) \
               AND turn.terminal_assistant_contract IS NOT NULL \
               AND (turn.terminal_state IS NULL OR turn.output_disposition IN ('missing','partial')) \
             ORDER BY turn.ordinal LIMIT 32",
        )?;
        let rows = statement.query_map(params![conversation_id, user_id], |row| row.get(0))?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn finish_native_reconciliation(
        &self,
        turn_id: &str,
        succeeded: bool,
    ) -> Result<(), LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = chrono::Utc::now().timestamp();
        let changed = transaction.execute(
            "UPDATE conversation_turns SET lifecycle_state=?1, \
               terminal_state=CASE WHEN ?2=1 THEN COALESCE(terminal_state, 'completed') ELSE terminal_state END, \
               terminal_source_key=CASE WHEN ?2=1 THEN COALESCE(terminal_source_key, ?3) ELSE terminal_source_key END, \
               settled_at=CASE WHEN ?2=1 THEN COALESCE(settled_at, ?4) ELSE settled_at END, \
               completed_at=CASE WHEN ?2=1 THEN COALESCE(completed_at, ?4) ELSE completed_at END, \
               integrity_state=CASE WHEN ?2=1 THEN integrity_state ELSE 'incomplete' END, \
               integrity_code=CASE WHEN ?2=1 THEN integrity_code ELSE 'native_reconciliation_failed' END, \
               entity_version=entity_version+1 \
             WHERE id=?5 AND lifecycle_state='catching_up'",
            params![
                if succeeded { "finalizing" } else { "failed" },
                succeeded as i64,
                format!("exec-local:{turn_id}"),
                now,
                turn_id
            ],
        )?;
        if changed != 1 {
            return Err(LedgerError::InvalidEvent(
                "turn is not awaiting native reconciliation".into(),
            ));
        }
        recompute_output_disposition(&transaction, turn_id)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn record_turn_evidence(&self, evidence: NewTurnEvidence<'_>) -> Result<(), LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        guard.execute(
            "INSERT INTO turn_execution_evidence( \
               id, turn_id, thread_id, git_head_before, git_head_after, \
               patch_artifact_id, verification_artifact_id, verification_kind, \
               verification_status, outcome_source, recorded_at \
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                evidence.id,
                evidence.turn_id,
                evidence.thread_id,
                evidence.git_head_before,
                evidence.git_head_after,
                evidence.patch_artifact_id,
                evidence.verification_artifact_id,
                evidence.verification_kind,
                evidence.verification_status,
                evidence.outcome_source,
                evidence.now,
            ],
        )?;
        Ok(())
    }
}
