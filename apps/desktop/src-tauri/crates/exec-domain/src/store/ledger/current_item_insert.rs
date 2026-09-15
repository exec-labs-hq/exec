use super::*;

pub fn insert_current_item(
    transaction: &Transaction<'_>,
    mutation: &ItemMutation<'_>,
    payload_sha256: &str,
    thread_id: &str,
    sequence: i64,
) -> Result<UpsertResult, LedgerError> {
    let content_sha256 = mutation
        .text_content
        .or(mutation.payload_json)
        .map(content_hash);
    transaction.execute(
        "INSERT INTO conversation_items( \
           id,conversation_id,user_id,sequence,source,kind,turn_id,parent_item_id, \
           content_origin,rights_basis,text_content,payload_json,content_sha256,created_at, \
           semantic_type,revision,normalized_status,native_status,current_payload_sha256, \
           recovered,post_settlement \
         ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21)",
        params![
            mutation.id,
            mutation.conversation_id,
            mutation.user_id,
            sequence,
            mutation.source.as_str(),
            mutation.kind.as_str(),
            mutation.turn_id,
            mutation.parent_item_id,
            mutation.content_origin.as_str(),
            mutation.rights_basis,
            mutation.text_content,
            mutation.payload_json,
            content_sha256,
            mutation.now,
            mutation.semantic_type,
            mutation.revision,
            mutation.normalized_status,
            mutation.native_status,
            payload_sha256,
            mutation.recovered as i64,
            mutation.post_settlement as i64,
        ],
    )?;
    let rowid = transaction.last_insert_rowid();
    transaction.execute(
        "INSERT INTO conversation_item_identities( \
           conversation_id,canonical_key,conversation_item_id \
         ) VALUES(?1,?2,?3)",
        params![
            mutation.conversation_id,
            mutation.canonical_key,
            mutation.id
        ],
    )?;
    if mutation.kind.is_searchable() {
        if let Some(text) = mutation.text_content {
            transaction.execute(
                "INSERT INTO conversation_search_fts(rowid,text_content) VALUES(?1,?2)",
                params![rowid, text],
            )?;
        }
    }
    let append_view = AppendItem {
        id: mutation.id,
        conversation_id: mutation.conversation_id,
        user_id: mutation.user_id,
        source: mutation.source,
        kind: mutation.kind,
        native_event_id: None,
        turn_id: mutation.turn_id,
        parent_item_id: mutation.parent_item_id,
        content_origin: mutation.content_origin,
        rights_basis: mutation.rights_basis,
        text_content: mutation.text_content,
        payload_json: mutation.payload_json,
        now: mutation.now,
    };
    crate::store::data_collection::queue_item_if_eligible(
        transaction,
        &append_view,
        thread_id,
        sequence,
        content_sha256.as_deref(),
    )?;
    touch_conversation_and_thread(
        transaction,
        mutation.conversation_id,
        thread_id,
        Some(sequence),
        mutation.now,
    )?;
    Ok(UpsertResult::Inserted {
        item_id: mutation.id.into(),
        sequence,
    })
}

pub fn replace_search_row(
    transaction: &Transaction<'_>,
    rowid: i64,
    old_kind: &str,
    old_text: Option<&str>,
    new_kind: ItemKind,
    new_text: Option<&str>,
) -> Result<(), LedgerError> {
    if ItemKind::parse(old_kind).is_some_and(ItemKind::is_searchable) && old_text.is_some() {
        transaction.execute(
            "DELETE FROM conversation_search_fts WHERE rowid=?1",
            [rowid],
        )?;
    }
    if new_kind.is_searchable() {
        if let Some(text) = new_text {
            transaction.execute(
                "INSERT INTO conversation_search_fts(rowid,text_content) VALUES(?1,?2)",
                params![rowid, text],
            )?;
        }
    }
    Ok(())
}

pub fn touch_conversation_and_thread(
    transaction: &Transaction<'_>,
    conversation_id: &str,
    thread_id: &str,
    sequence: Option<i64>,
    now: i64,
) -> Result<(), LedgerError> {
    match sequence {
        Some(sequence) => {
            transaction.execute(
                "UPDATE conversations SET last_sequence=?1,updated_at=?2, \
                   entity_version=entity_version+1 WHERE id=?3",
                params![sequence, now, conversation_id],
            )?;
        }
        None => {
            transaction.execute(
                "UPDATE conversations SET updated_at=?1,entity_version=entity_version+1 WHERE id=?2",
                params![now, conversation_id],
            )?;
        }
    }
    transaction.execute(
        "UPDATE threads SET last_active_conversation_id=?1,last_active=?2,updated_at=?2 \
         WHERE id=?3",
        params![conversation_id, now, thread_id],
    )?;
    Ok(())
}

pub fn append_item_in_transaction(
    transaction: &Transaction<'_>,
    item: &AppendItem<'_>,
) -> Result<AppendOutcome, LedgerError> {
    validate_append_item(item)?;
    let conversation: Option<(String, String, i64)> = transaction
        .query_row(
            "SELECT conversation.user_id, conversation.thread_id, conversation.last_sequence \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             WHERE conversation.id = ?1 AND conversation.deleted_at IS NULL \
               AND conversation.archived_at IS NULL AND thread.deleted_at IS NULL \
               AND thread.state = 'active'",
            params![item.conversation_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let (owner, thread_id, last_sequence) = match conversation {
        None => return Err(LedgerError::UnknownConversation),
        Some((owner, _, _)) if owner != item.user_id => return Err(LedgerError::NotOwned),
        Some(row) => row,
    };
    debug_assert_eq!(owner, item.user_id);

    if let Some(native_event_id) = item.native_event_id {
        let existing: Option<(String, i64)> = transaction
            .query_row(
                "SELECT id, sequence FROM conversation_items \
                 WHERE conversation_id = ?1 AND native_event_id = ?2",
                params![item.conversation_id, native_event_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((item_id, sequence)) = existing {
            return Ok(AppendOutcome::Deduplicated { item_id, sequence });
        }
    }

    let sequence = last_sequence + 1;
    let content_sha256 = item.text_content.or(item.payload_json).map(content_hash);
    transaction.execute(
        "INSERT INTO conversation_items( \
           id, conversation_id, user_id, sequence, source, kind, turn_id, \
           parent_item_id, native_event_id, content_origin, rights_basis, \
           text_content, payload_json, content_sha256, created_at \
         ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            item.id,
            item.conversation_id,
            item.user_id,
            sequence,
            item.source.as_str(),
            item.kind.as_str(),
            item.turn_id,
            item.parent_item_id,
            item.native_event_id,
            item.content_origin.as_str(),
            item.rights_basis,
            item.text_content,
            item.payload_json,
            content_sha256,
            item.now,
        ],
    )?;
    crate::store::data_collection::queue_item_if_eligible(
        transaction,
        item,
        &thread_id,
        sequence,
        content_sha256.as_deref(),
    )?;
    if item.kind.is_searchable() {
        if let Some(text) = item.text_content {
            let rowid = transaction.last_insert_rowid();
            transaction.execute(
                "INSERT INTO conversation_search_fts(rowid, text_content) VALUES(?1, ?2)",
                params![rowid, text],
            )?;
        }
    }
    transaction.execute(
        "UPDATE conversations SET last_sequence = ?1, updated_at = ?2, \
           entity_version = entity_version + 1 WHERE id = ?3",
        params![sequence, item.now, item.conversation_id],
    )?;
    transaction.execute(
        "UPDATE threads SET last_active_conversation_id = ?1, last_active = ?2, \
           updated_at = ?2 WHERE id = ?3",
        params![item.conversation_id, item.now, thread_id],
    )?;
    Ok(AppendOutcome::Appended {
        item_id: item.id.to_string(),
        sequence,
    })
}
