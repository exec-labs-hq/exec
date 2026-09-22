use super::*;

pub fn set_conversation_state_in_transaction(
    transaction: &Transaction<'_>,
    user_id: &str,
    conversation_id: &str,
    state: ConversationState,
    now: i64,
) -> Result<(), LedgerError> {
    let changed = transaction.execute(
        "UPDATE conversations SET state = ?1, updated_at = ?2, \
           entity_version = entity_version + 1 \
         WHERE id = ?3 AND user_id = ?4 AND deleted_at IS NULL",
        params![state.as_str(), now, conversation_id, user_id],
    )?;
    if changed == 0 {
        return Err(LedgerError::UnknownConversation);
    }
    Ok(())
}

pub fn latest_open_turn_id_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
) -> Result<Option<String>, LedgerError> {
    transaction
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

pub fn turn_id_for_native_id_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    native_turn_id: &str,
) -> Result<Option<String>, LedgerError> {
    transaction
        .query_row(
            "SELECT id FROM conversation_turns \
             WHERE conversation_id = ?1 AND native_turn_id = ?2",
            params![conversation_id, native_turn_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(Into::into)
}

pub fn bind_native_turn_to_open_turn_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    native_turn_id: &str,
) -> Result<Option<String>, LedgerError> {
    if let Some(existing) =
        turn_id_for_native_id_in_transaction(transaction, conversation_id, native_turn_id)?
    {
        return Ok(Some(existing));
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
            "UPDATE conversation_turns SET native_turn_id = ?1, \
               entity_version = entity_version + 1 WHERE id = ?2",
            params![native_turn_id, turn_id],
        )?;
    }
    Ok(candidate)
}

pub fn optional_exact_turn_id_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    exec_turn_id: Option<&str>,
) -> Result<Option<String>, LedgerError> {
    let Some(exec_turn_id) = exec_turn_id else {
        return Ok(None);
    };
    exact_turn_id_in_transaction(transaction, conversation_id, Some(exec_turn_id))
}

pub fn exact_turn_id_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    exec_turn_id: Option<&str>,
) -> Result<Option<String>, LedgerError> {
    let exec_turn_id = exec_turn_id.ok_or_else(|| {
        LedgerError::InvalidEvent("turn-owned harness event has no Exec turn id".into())
    })?;
    let exists: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversation_turns \
         WHERE id = ?1 AND conversation_id = ?2)",
        params![exec_turn_id, conversation_id],
        |row| row.get::<_, i64>(0).map(|value| value == 1),
    )?;
    if !exists {
        return Err(LedgerError::InvalidEvent(
            "harness event references an unknown Exec turn".into(),
        ));
    }
    Ok(Some(exec_turn_id.to_owned()))
}

pub fn bind_native_turn_to_exact_turn_in_transaction(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    exec_turn_id: &str,
    native_turn_id: &str,
) -> Result<Option<String>, LedgerError> {
    let current: Option<Option<String>> = transaction
        .query_row(
            "SELECT native_turn_id FROM conversation_turns \
             WHERE id = ?1 AND conversation_id = ?2",
            params![exec_turn_id, conversation_id],
            |row| row.get(0),
        )
        .optional()?;
    match current {
        None => Err(LedgerError::InvalidEvent(
            "harness event references an unknown Exec turn".into(),
        )),
        Some(Some(existing)) if existing != native_turn_id => Err(LedgerError::InvalidEvent(
            "Exec turn is already bound to another native turn".into(),
        )),
        Some(Some(_)) => Ok(Some(exec_turn_id.to_owned())),
        Some(None) => {
            transaction.execute(
                "UPDATE conversation_turns SET native_turn_id = ?1, \
                   entity_version = entity_version + 1 WHERE id = ?2",
                params![native_turn_id, exec_turn_id],
            )?;
            Ok(Some(exec_turn_id.to_owned()))
        }
    }
}

pub fn settle_turn_in_transaction(
    transaction: &Transaction<'_>,
    settlement: &TurnSettlement<'_>,
) -> Result<(), LedgerError> {
    let current: Option<(Option<String>, Option<String>)> = transaction
        .query_row(
            "SELECT terminal_state,terminal_source_key FROM conversation_turns WHERE id=?1",
            [settlement.turn_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((terminal_state, terminal_source_key)) = current else {
        return Err(LedgerError::UnknownConversation);
    };
    match (terminal_state.as_deref(), terminal_source_key.as_deref()) {
        (Some(state), Some(source))
            if state == settlement.terminal_state.as_str()
                && source == settlement.terminal_source_key => {}
        (Some(_), _) => {
            return Err(LedgerError::InvalidEvent(
                "terminal execution state is immutable".into(),
            ));
        }
        (None, _) => {
            transaction.execute(
                "UPDATE conversation_turns SET lifecycle_state='finalizing',terminal_state=?1, \
                   terminal_source_key=?2,settled_at=?3,completed_at=?3, \
                   entity_version=entity_version+1 WHERE id=?4 AND terminal_state IS NULL",
                params![
                    settlement.terminal_state.as_str(),
                    settlement.terminal_source_key,
                    settlement.now,
                    settlement.turn_id
                ],
            )?;
            sweep_working_items_to_terminal(
                transaction,
                settlement.turn_id,
                settlement.terminal_state,
            )?;
            super::subagent_tasks::sweep_open_subagent_tasks_to_terminal(
                transaction,
                settlement.turn_id,
                settlement.terminal_state,
                settlement.now,
            )?;
        }
    }
    recompute_output_disposition(transaction, settlement.turn_id)?;
    Ok(())
}

/// The item status that an unfinished activity inherits when its turn ends.
///
/// An interrupted turn cut the item off, so it reads as cancelled rather than
/// failed; a completed turn's stragglers are treated as succeeded. This never
/// invents success for a turn that failed, which is what makes a hung native
/// sub-agent surface honestly instead of spinning forever.
fn terminal_item_status(state: TurnTerminalState) -> &'static str {
    match state {
        TurnTerminalState::Completed => "succeeded",
        TurnTerminalState::Failed => "failed",
        TurnTerminalState::Interrupted | TurnTerminalState::Cancelled => "cancelled",
    }
}

/// Guarantee that no activity item outlives its turn as "working".
///
/// Called exactly once, when a turn first transitions to terminal. A vendor can
/// leave a tool call (e.g. `spawnAgent`) reported as `inProgress` even on its
/// completion frame, which would otherwise strand the transcript on a spinner
/// that nothing can ever clear. Both the durable column and the payload the UI
/// renders from are updated, so every reader - live transcript, worker view,
/// exports, and a fresh read after restart - agrees the work has stopped.
fn sweep_working_items_to_terminal(
    transaction: &Transaction<'_>,
    turn_id: &str,
    terminal_state: TurnTerminalState,
) -> Result<(), LedgerError> {
    let status = terminal_item_status(terminal_state);
    transaction.execute(
        "UPDATE conversation_items \
           SET normalized_status=?1, \
               payload_json=CASE \
                 WHEN payload_json IS NOT NULL AND json_valid(payload_json) \
                 THEN json_set(payload_json, '$.status', ?1) \
                 ELSE payload_json END, \
               entity_version=entity_version+1 \
         WHERE turn_id=?2 AND normalized_status='working' AND deleted_at IS NULL",
        params![status, turn_id],
    )?;
    Ok(())
}
