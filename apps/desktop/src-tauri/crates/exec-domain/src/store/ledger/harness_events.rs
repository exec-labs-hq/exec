use super::*;

impl Store {
    /// Persist one validated event from the Harness Host.
    ///
    /// The host can only address a conversation by its locally generated session
    /// id. Ownership is still resolved from SQLite here rather than trusting the
    /// process or renderer to provide a user id. Streaming deltas deliberately
    /// remain transient: the completed message is the durable record, which
    /// avoids storing an arbitrary number of partial rows for one response. Reasoning deltas are
    /// transient for the same reason; the durable reasoning item is an item upsert.
    pub fn append_harness_event(
        &self,
        conversation_id: &str,
        envelope: &HarnessEventEnvelope,
        now: i64,
    ) -> Result<(), LedgerError> {
        // Live text is never persisted. The generated enum is untagged and `kind` is a plain string,
        // so a wire `reasoning_delta` has the same shape as `message_delta` and decodes as
        // `MessageDeltaEvent` (the first variant that fits). Both arms are listed so this stays
        // correct if the generator ever orders them differently.
        if matches!(
            envelope.event,
            HarnessEvent::MessageDeltaEvent(_) | HarnessEvent::ReasoningDeltaEvent(_)
        ) {
            return Ok(());
        }
        if let HarnessEvent::ItemUpsertEvent(event) = &envelope.event {
            return self.append_item_upsert_event(conversation_id, envelope, event, now);
        }
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing: Option<i64> = transaction
            .query_row(
                "SELECT sequence FROM conversation_items \
                 WHERE conversation_id = ?1 AND native_event_id = ?2",
                params![conversation_id, envelope.event_id],
                |row| row.get(0),
            )
            .optional()?;
        if existing.is_some() {
            transaction.commit()?;
            return Ok(());
        }
        let (user_id, harness_id, native_session_id, project_id): (
            String,
            String,
            Option<String>,
            Option<String>,
        ) = transaction
            .query_row(
                "SELECT conv.user_id, conv.harness_id, conv.native_session_id, repo.path \
                 FROM conversations conv \
                 JOIN threads thread ON thread.id = conv.thread_id \
                 LEFT JOIN repositories repo ON repo.id = thread.repository_id \
                 WHERE conv.id = ?1 AND conv.deleted_at IS NULL",
                params![conversation_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?
            .ok_or(LedgerError::UnknownConversation)?;
        let payload_json = serde_json::to_string(&envelope.event).map_err(|error| {
            LedgerError::InvalidEvent(format!("could not encode harness event: {error}"))
        })?;
        let was_terminal_before = envelope
            .exec_turn_id
            .as_deref()
            .map(|turn_id| turn_is_terminal(&transaction, turn_id))
            .transpose()?
            .unwrap_or(false);
        let (kind, text_content, content_origin, turn_id) = match &envelope.event {
            HarnessEvent::MessageCompletedEvent(event) => (
                ItemKind::AssistantMessage,
                Some(event.text.as_str()),
                ContentOrigin::HarnessGenerated,
                exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?,
            ),
            HarnessEvent::ActivityEvent(_) => (
                ItemKind::Activity,
                None,
                ContentOrigin::HarnessGenerated,
                exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?,
            ),
            HarnessEvent::ApprovalRequestEvent(_) => (
                ItemKind::ApprovalRequest,
                None,
                ContentOrigin::HarnessGenerated,
                exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?,
            ),
            HarnessEvent::QuestionEvent(_) => (
                ItemKind::Question,
                None,
                ContentOrigin::HarnessGenerated,
                exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?,
            ),
            HarnessEvent::UsageEvent(_) => (
                ItemKind::Usage,
                None,
                ContentOrigin::HarnessGenerated,
                optional_exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?,
            ),
            HarnessEvent::SessionErrorEvent(event) => {
                set_conversation_state_in_transaction(
                    &transaction,
                    &user_id,
                    conversation_id,
                    ConversationState::Failed,
                    now,
                )?;
                (
                    ItemKind::Error,
                    // Keep the coding agent's own words. This is the durable
                    // record of why a turn failed, and it is what a worker's
                    // parent is later handed verbatim - dropping it here would
                    // erase the only honest account of the failure.
                    Some(event.failure.message.as_str()),
                    ContentOrigin::SystemGenerated,
                    exact_turn_id_in_transaction(
                        &transaction,
                        conversation_id,
                        envelope.exec_turn_id.as_deref(),
                    )?,
                )
            }
            HarnessEvent::PhaseChangedEvent(event) => {
                set_conversation_state_in_transaction(
                    &transaction,
                    &user_id,
                    conversation_id,
                    ConversationState::from_session_phase(event.phase),
                    now,
                )?;
                (
                    ItemKind::State,
                    None,
                    ContentOrigin::SystemGenerated,
                    optional_exact_turn_id_in_transaction(
                        &transaction,
                        conversation_id,
                        envelope.exec_turn_id.as_deref(),
                    )?,
                )
            }
            HarnessEvent::TurnEvent(event) => {
                let exec_turn_id = exact_turn_id_in_transaction(
                    &transaction,
                    conversation_id,
                    envelope.exec_turn_id.as_deref(),
                )?
                .expect("exact turn correlation is required");
                let turn_id = match event.status {
                    TurnEventStatus::Started => bind_native_turn_to_exact_turn_in_transaction(
                        &transaction,
                        conversation_id,
                        &exec_turn_id,
                        &event.native_turn_id,
                    )?,
                    TurnEventStatus::Completed
                    | TurnEventStatus::Interrupted
                    | TurnEventStatus::Failed
                    | TurnEventStatus::Cancelled => {
                        bind_native_turn_to_exact_turn_in_transaction(
                            &transaction,
                            conversation_id,
                            &exec_turn_id,
                            &event.native_turn_id,
                        )?;
                        settle_turn_in_transaction(
                            &transaction,
                            &TurnSettlement {
                                turn_id: &exec_turn_id,
                                terminal_source_key: &envelope.event_id,
                                terminal_state: terminal_state_for_event(event.status),
                                now,
                            },
                        )?;
                        Some(exec_turn_id)
                    }
                };
                (
                    ItemKind::State,
                    None,
                    ContentOrigin::SystemGenerated,
                    turn_id,
                )
            }
            HarnessEvent::CommandsChangedEvent(_)
            | HarnessEvent::ModelsChangedEvent(_)
            | HarnessEvent::InventoryChangedEvent(_) => {
                if payload_json.len() > MAX_PAYLOAD_BYTES {
                    transaction.commit()?;
                    return Ok(());
                }
                (ItemKind::State, None, ContentOrigin::SystemGenerated, None)
            }
            HarnessEvent::MessageDeltaEvent(_) | HarnessEvent::ReasoningDeltaEvent(_) => {
                unreachable!("deltas return above")
            }
            HarnessEvent::ItemUpsertEvent(_) => unreachable!("item upserts return above"),
        };
        let outcome = append_item_in_transaction(
            &transaction,
            &AppendItem {
                id: &format!("event:{}", envelope.event_id),
                conversation_id,
                user_id: &user_id,
                source: ItemSource::Harness,
                kind,
                native_event_id: Some(&envelope.event_id),
                turn_id: turn_id.as_deref(),
                parent_item_id: None,
                content_origin,
                rights_basis: "harness_output",
                text_content,
                payload_json: Some(&payload_json),
                now,
            },
        )?;
        if was_terminal_before {
            transaction.execute(
                "UPDATE conversation_items SET post_settlement=1 WHERE id=?1",
                [outcome.item_id()],
            )?;
        }
        if kind == ItemKind::AssistantMessage {
            if let Some(turn_id) = turn_id.as_deref() {
                recompute_output_disposition(&transaction, turn_id)?;
            }
        }
        enqueue_harness_event_outbox(
            &transaction,
            envelope,
            kind,
            text_content,
            outcome.sequence(),
            &harness_id,
            native_session_id.as_deref(),
            project_id.as_deref(),
            conversation_id,
            now,
        )?;
        transaction.commit()?;
        Ok(())
    }
}
