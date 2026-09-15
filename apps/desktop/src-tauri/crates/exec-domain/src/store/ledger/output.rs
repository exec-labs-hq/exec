use super::*;

pub fn turn_is_terminal(transaction: &Transaction<'_>, turn_id: &str) -> Result<bool, LedgerError> {
    transaction
        .query_row(
            "SELECT terminal_state IS NOT NULL FROM conversation_turns WHERE id=?1",
            [turn_id],
            |row| row.get::<_, i64>(0).map(|value| value == 1),
        )
        .optional()?
        .ok_or_else(|| LedgerError::InvalidEvent("item references an unknown Exec turn".into()))
}

/// Recompute terminal assistant truth from current rows only.
///
/// This function must run inside every transaction that can alter an assistant
/// item or one of its descendant blocks. It deliberately reads no wall clock
/// and accepts no adapter-proposed disposition.
pub fn recompute_output_disposition(
    transaction: &Transaction<'_>,
    turn_id: &str,
) -> Result<Option<OutputDisposition>, LedgerError> {
    transaction.execute(
        "UPDATE conversation_turns SET lifecycle_state=CASE \
           WHEN EXISTS(SELECT 1 FROM artifact_ingests \
                       WHERE turn_id=?1 AND status IN ('open','finalizing')) \
             THEN 'finalizing' ELSE 'settled' END \
         WHERE id=?1 AND terminal_state IS NOT NULL AND lifecycle_state<>'catching_up'",
        [turn_id],
    )?;
    let contract: Option<String> = transaction
        .query_row(
            "SELECT terminal_assistant_contract FROM conversation_turns WHERE id=?1",
            [turn_id],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    let Some(contract) = contract else {
        return Ok(None);
    };

    let mut statement = transaction.prepare(
        "SELECT item.recovered, item.normalized_status, \
                COALESCE(length(item.text_content),0), \
                EXISTS( \
                  SELECT 1 FROM conversation_item_content_blocks AS block \
                  LEFT JOIN artifact_objects AS artifact ON artifact.id=block.artifact_id \
                  WHERE block.conversation_item_id=item.id AND ( \
                    block.complete=0 OR block.pending_artifact_stream_key IS NOT NULL OR \
                    (block.storage_kind='artifact' AND (artifact.id IS NULL OR artifact.deleted_at IS NOT NULL)) \
                  ) \
                ), \
                COALESCE(( \
                  SELECT SUM(CASE WHEN block.storage_kind='reference' THEN 0 ELSE block.byte_count END) \
                  FROM conversation_item_content_blocks AS block \
                  WHERE block.conversation_item_id=item.id \
                ),0) \
         FROM conversation_items AS item \
         WHERE item.turn_id=?1 AND item.kind='assistant_message' AND item.deleted_at IS NULL",
    )?;
    let rows = statement.query_map([turn_id], |row| {
        Ok((
            row.get::<_, i64>(0)? == 1,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, i64>(3)? == 1,
            row.get::<_, i64>(4)?,
        ))
    })?;

    let mut incomplete = false;
    let mut incomplete_usable = false;
    let mut complete_recovered = false;
    let mut complete_normal = false;
    for row in rows {
        let (recovered, status, text_bytes, incomplete_block, block_bytes) = row?;
        let usable = text_bytes > 0 || block_bytes > 0;
        let item_incomplete = status
            .as_deref()
            .is_some_and(|status| !matches!(status, "completed" | "succeeded"));
        if item_incomplete || incomplete_block {
            incomplete = true;
            incomplete_usable |= usable;
        } else if usable && recovered {
            complete_recovered = true;
        } else if usable {
            complete_normal = true;
        }
    }

    let disposition = if incomplete {
        if incomplete_usable {
            OutputDisposition::Partial
        } else {
            OutputDisposition::Missing
        }
    } else if complete_recovered {
        OutputDisposition::Recovered
    } else if complete_normal {
        OutputDisposition::Present
    } else {
        match contract.as_str() {
            "required" => OutputDisposition::Missing,
            "optional" => OutputDisposition::UnverifiedEmpty,
            "not_applicable" => OutputDisposition::IntentionallyEmpty,
            _ => {
                return Err(LedgerError::Database(
                    "stored terminal assistant contract is invalid".into(),
                ));
            }
        }
    };
    transaction.execute(
        "UPDATE conversation_turns SET output_disposition=?1, \
           entity_version=entity_version+1 WHERE id=?2 AND output_disposition IS NOT ?1",
        params![disposition.as_str(), turn_id],
    )?;
    Ok(Some(disposition))
}
