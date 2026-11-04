use super::*;

pub fn accept_user_turn_in_transaction(
    transaction: &Transaction<'_>,
    input: &BeginUserTurn<'_>,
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
    let outcome = append_item_in_transaction(transaction, &input.item)?;
    let ordinal = begin_turn_in_transaction(transaction, &input.turn)?;
    insert_user_attachments_in_transaction(transaction, &input.item, attachments)?;
    if ordinal == 1 {
        name_conversation_from_first_task(transaction, input, attachments)?;
    }
    personal_wake_reset::reset_after_human_turn(transaction, input, &outcome)?;
    if matches!(outcome, AppendOutcome::Appended { .. }) {
        personal_memory_intake::enqueue_human_item(
            transaction,
            input.item.user_id,
            input.item.conversation_id,
            outcome.item_id(),
        );
    }
    Ok(ordinal)
}

pub fn begin_turn_in_transaction(
    transaction: &Transaction<'_>,
    turn: &NewTurn<'_>,
) -> Result<i64, LedgerError> {
    if let Some(native_turn_id) = turn.native_turn_id {
        let existing: Option<i64> = transaction
            .query_row(
                "SELECT ordinal FROM conversation_turns \
                 WHERE conversation_id = ?1 AND native_turn_id = ?2",
                params![turn.conversation_id, native_turn_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(ordinal) = existing {
            return Ok(ordinal);
        }
    }

    let ordinal: i64 = transaction.query_row(
        "SELECT COALESCE(MAX(ordinal), 0) + 1 FROM conversation_turns \
         WHERE conversation_id = ?1",
        params![turn.conversation_id],
        |row| row.get(0),
    )?;
    transaction.execute(
        "INSERT INTO conversation_turns( \
           id, conversation_id, user_item_id, ordinal, native_turn_id, \
           harness_id, model_id, adapter_version, started_at, created_at, \
           lifecycle_state, terminal_assistant_contract \
         ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, 'working', \
           (SELECT terminal_assistant_contract FROM conversations WHERE id=?2))",
        params![
            turn.id,
            turn.conversation_id,
            turn.user_item_id,
            ordinal,
            turn.native_turn_id,
            turn.harness_id,
            turn.model_id,
            turn.adapter_version,
            turn.now,
        ],
    )?;
    let updated = transaction.execute(
        "UPDATE conversation_items SET turn_id = ?1 WHERE id = ?2 AND conversation_id = ?3",
        params![turn.id, turn.user_item_id, turn.conversation_id],
    )?;
    if updated != 1 {
        return Err(LedgerError::Database(
            "turn user item is missing from its conversation".into(),
        ));
    }
    Ok(ordinal)
}

/// Name a conversation after the first task a person committed to it.
///
/// This runs inside the same transaction as the user item and its turn, so the
/// title a person sees is derived exactly once from durable history rather than
/// from renderer state that a crash could lose. It only ever replaces a
/// generated placeholder: a title the person or the coding agent chose is
/// never overwritten.
pub fn name_conversation_from_first_task(
    transaction: &Transaction<'_>,
    input: &BeginUserTurn<'_>,
    attachments: &[NewUserAttachment<'_>],
) -> Result<(), LedgerError> {
    if input.item.content_origin != ContentOrigin::HumanProvided {
        return Ok(());
    }
    let Some(title) = input
        .item
        .text_content
        .and_then(crate::store::conversations::derive_conversation_title)
        .or_else(|| {
            attachments
                .iter()
                .filter(|attachment| attachment.media_type.starts_with("text/"))
                .find_map(|attachment| {
                    crate::store::conversations::derive_title_from_text_file(std::path::Path::new(
                        attachment.storage_path,
                    ))
                })
        })
    else {
        return Ok(());
    };
    transaction.execute(
        "UPDATE conversations SET title = ?1, entity_version = entity_version + 1 \
         WHERE id = ?2 AND user_id = ?3 AND deleted_at IS NULL \
           AND title_source = 'generated'",
        params![title, input.item.conversation_id, input.item.user_id],
    )?;
    Ok(())
}
