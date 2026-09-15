use super::*;

pub fn upsert_current_item_in_transaction(
    transaction: &Transaction<'_>,
    mutation: &ItemMutation<'_>,
    payload_sha256: &str,
) -> Result<UpsertResult, LedgerError> {
    let conversation: Option<(String, String, i64)> = transaction
        .query_row(
            "SELECT user_id, thread_id, last_sequence FROM conversations \
             WHERE id=?1 AND deleted_at IS NULL",
            [mutation.conversation_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let (owner, thread_id, last_sequence) = match conversation {
        None => return Err(LedgerError::UnknownConversation),
        Some((owner, _, _)) if owner != mutation.user_id => return Err(LedgerError::NotOwned),
        Some(row) => row,
    };
    debug_assert_eq!(owner, mutation.user_id);
    let existing = transaction
        .query_row(
            "SELECT item.id,item.sequence,item.revision,item.current_payload_sha256, \
                    item.turn_id,item.parent_item_id,item.source,item.kind,item.rowid,item.text_content \
             FROM conversation_item_identities AS identity \
             JOIN conversation_items AS item ON item.id=identity.conversation_item_id \
             WHERE identity.conversation_id=?1 AND identity.canonical_key=?2 \
               AND item.deleted_at IS NULL",
            params![mutation.conversation_id, mutation.canonical_key],
            |row| {
                Ok(ExistingCurrentItem {
                    id: row.get(0)?,
                    sequence: row.get(1)?,
                    revision: row.get(2)?,
                    payload_sha256: row.get(3)?,
                    turn_id: row.get(4)?,
                    parent_item_id: row.get(5)?,
                    source: row.get(6)?,
                    kind: row.get(7)?,
                    rowid: row.get(8)?,
                    text_content: row.get(9)?,
                })
            },
        )
        .optional()?;

    let Some(existing) = existing else {
        validate_item_relations(transaction, mutation)?;
        return insert_current_item(
            transaction,
            mutation,
            payload_sha256,
            &thread_id,
            last_sequence + 1,
        );
    };
    if mutation.revision < existing.revision {
        return Ok(UpsertResult::Stale {
            item_id: existing.id,
            sequence: existing.sequence,
        });
    }
    if mutation.revision == existing.revision {
        if payload_sha256 == existing.payload_sha256 {
            return Ok(UpsertResult::Duplicate {
                item_id: existing.id,
                sequence: existing.sequence,
            });
        }
        if let Some(turn_id) = existing.turn_id.as_deref() {
            transaction.execute(
                "UPDATE conversation_turns SET integrity_state='incomplete', \
                   integrity_code='canonical_key_conflict',entity_version=entity_version+1 \
                 WHERE id=?1 AND conversation_id=?2",
                params![turn_id, mutation.conversation_id],
            )?;
        }
        return Ok(UpsertResult::ConflictKeptCurrent {
            item_id: existing.id,
            sequence: existing.sequence,
        });
    }

    validate_item_relations(transaction, mutation)?;
    validate_immutable_current_item(&existing, mutation)?;
    replace_search_row(
        transaction,
        existing.rowid,
        &existing.kind,
        existing.text_content.as_deref(),
        mutation.kind,
        mutation.text_content,
    )?;
    let content_sha256 = mutation
        .text_content
        .or(mutation.payload_json)
        .map(content_hash);
    let changed = transaction.execute(
        "UPDATE conversation_items SET semantic_type=?1,revision=?2,normalized_status=?3, \
           native_status=?4,current_payload_sha256=?5,content_origin=?6,rights_basis=?7, \
           text_content=?8,payload_json=?9,content_sha256=?10,recovered=?11,post_settlement=?12, \
           entity_version=entity_version+1 \
         WHERE id=?13 AND conversation_id=?14 AND deleted_at IS NULL",
        params![
            mutation.semantic_type,
            mutation.revision,
            mutation.normalized_status,
            mutation.native_status,
            payload_sha256,
            mutation.content_origin.as_str(),
            mutation.rights_basis,
            mutation.text_content,
            mutation.payload_json,
            content_sha256,
            mutation.recovered as i64,
            mutation.post_settlement as i64,
            existing.id,
            mutation.conversation_id,
        ],
    )?;
    if changed != 1 {
        return Err(LedgerError::Database(
            "current item disappeared during its update".into(),
        ));
    }
    touch_conversation_and_thread(
        transaction,
        mutation.conversation_id,
        &thread_id,
        None,
        mutation.now,
    )?;
    Ok(UpsertResult::Updated {
        item_id: existing.id,
        sequence: existing.sequence,
    })
}
