use super::*;

pub fn conversation_turns_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
) -> Result<Vec<LedgerTurn>, LedgerError> {
    let owned: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversations \
         WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL)",
        params![conversation_id, user_id],
        |row| row.get(0),
    )?;
    if !owned {
        return Err(LedgerError::UnknownConversation);
    }
    let mut statement = connection.prepare(
        "SELECT id,user_item_id,ordinal,lifecycle_state,terminal_state, \
                terminal_assistant_contract,output_disposition,integrity_state, \
                integrity_code,integrity_category,integrity_event_id,integrity_detail, \
                settled_at,completed_at \
         FROM conversation_turns WHERE conversation_id=?1 ORDER BY ordinal",
    )?;
    let rows = statement.query_map([conversation_id], |row| {
        Ok(LedgerTurn {
            id: row.get(0)?,
            user_item_id: row.get(1)?,
            ordinal: row.get(2)?,
            lifecycle_state: row.get(3)?,
            terminal_state: row.get(4)?,
            terminal_assistant_contract: row.get(5)?,
            output_disposition: row.get(6)?,
            integrity_state: row.get(7)?,
            integrity_code: row.get(8)?,
            integrity_category: row.get(9)?,
            integrity_event_id: row.get(10)?,
            integrity_detail: row.get(11)?,
            settled_at: row.get(12)?,
            completed_at: row.get(13)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

pub fn conversation_turns_for_window_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
    oldest: i64,
    newest: i64,
) -> Result<Vec<LedgerTurn>, LedgerError> {
    let mut statement = connection.prepare(
        "SELECT turn.id,turn.user_item_id,turn.ordinal,turn.lifecycle_state,turn.terminal_state, \
                turn.terminal_assistant_contract,turn.output_disposition,turn.integrity_state, \
                turn.integrity_code,turn.integrity_category,turn.integrity_event_id, \
                turn.integrity_detail,turn.settled_at,turn.completed_at \
         FROM conversation_turns AS turn \
         JOIN conversations AS conversation ON conversation.id=turn.conversation_id \
         WHERE conversation.id=?1 AND conversation.user_id=?2 AND conversation.deleted_at IS NULL \
           AND ( \
             EXISTS(SELECT 1 FROM conversation_items AS item \
                    WHERE item.turn_id=turn.id AND item.sequence BETWEEN ?3 AND ?4) \
             OR EXISTS(SELECT 1 FROM conversation_items AS item \
                       WHERE item.id=turn.user_item_id AND item.sequence BETWEEN ?3 AND ?4) \
           ) \
         ORDER BY turn.ordinal",
    )?;
    let rows = statement.query_map(params![conversation_id, user_id, oldest, newest], |row| {
        Ok(LedgerTurn {
            id: row.get(0)?,
            user_item_id: row.get(1)?,
            ordinal: row.get(2)?,
            lifecycle_state: row.get(3)?,
            terminal_state: row.get(4)?,
            terminal_assistant_contract: row.get(5)?,
            output_disposition: row.get(6)?,
            integrity_state: row.get(7)?,
            integrity_code: row.get(8)?,
            integrity_category: row.get(9)?,
            integrity_event_id: row.get(10)?,
            integrity_detail: row.get(11)?,
            settled_at: row.get(12)?,
            completed_at: row.get(13)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

pub fn conversation_timeline_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
    after_sequence: i64,
    limit: i64,
) -> Result<Vec<LedgerItem>, LedgerError> {
    let mut statement = connection.prepare(
        "SELECT id, sequence, source, kind, turn_id, parent_item_id, \
                text_content, payload_json, content_sha256, created_at,recovered,post_settlement \
         FROM conversation_items \
         WHERE conversation_id = ?1 AND user_id = ?2 AND deleted_at IS NULL \
           AND sequence > ?3 \
         ORDER BY sequence \
         LIMIT ?4",
    )?;
    let mut items = statement
        .query_map(
            params![conversation_id, user_id, after_sequence, limit],
            |row| {
                Ok(LedgerItem {
                    id: row.get(0)?,
                    sequence: row.get(1)?,
                    source: row.get(2)?,
                    kind: row.get(3)?,
                    turn_id: row.get(4)?,
                    parent_item_id: row.get(5)?,
                    text_content: row.get(6)?,
                    payload_json: row.get(7)?,
                    content_sha256: row.get(8)?,
                    created_at: row.get(9)?,
                    recovered: row.get::<_, i64>(10)? == 1,
                    post_settlement: row.get::<_, i64>(11)? == 1,
                    content_blocks: Vec::new(),
                    content_blocks_truncated: false,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    content_blocks::attach_content_blocks(connection, &mut items)?;
    Ok(items)
}

/// Read the newest restore page without making a long conversation paint from
/// its oldest message. The SQL reads backwards for the index, then reverses to
/// retain chronological rendering order.
pub fn conversation_timeline_tail_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
    limit: i64,
) -> Result<Vec<LedgerItem>, LedgerError> {
    let mut statement = connection.prepare(
        "SELECT id, sequence, source, kind, turn_id, parent_item_id, \
                text_content, payload_json, content_sha256, created_at,recovered,post_settlement \
         FROM conversation_items \
         WHERE conversation_id = ?1 AND user_id = ?2 AND deleted_at IS NULL \
         ORDER BY sequence DESC \
         LIMIT ?3",
    )?;
    let mut items = statement
        .query_map(params![conversation_id, user_id, limit], |row| {
            Ok(LedgerItem {
                id: row.get(0)?,
                sequence: row.get(1)?,
                source: row.get(2)?,
                kind: row.get(3)?,
                turn_id: row.get(4)?,
                parent_item_id: row.get(5)?,
                text_content: row.get(6)?,
                payload_json: row.get(7)?,
                content_sha256: row.get(8)?,
                created_at: row.get(9)?,
                recovered: row.get::<_, i64>(10)? == 1,
                post_settlement: row.get::<_, i64>(11)? == 1,
                content_blocks: Vec::new(),
                content_blocks_truncated: false,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    items.reverse();
    content_blocks::attach_content_blocks(connection, &mut items)?;
    Ok(items)
}

pub fn conversation_timeline_before_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
    before_sequence: Option<i64>,
    limit: i64,
) -> Result<Vec<LedgerItem>, LedgerError> {
    let boundary = before_sequence.unwrap_or(i64::MAX);
    let mut statement = connection.prepare(
        "SELECT id, sequence, source, kind, turn_id, parent_item_id, \
                text_content, payload_json, content_sha256, created_at,recovered,post_settlement \
         FROM conversation_items \
         WHERE conversation_id = ?1 AND user_id = ?2 AND deleted_at IS NULL \
           AND sequence < ?3 \
         ORDER BY sequence DESC \
         LIMIT ?4",
    )?;
    let mut items = statement
        .query_map(
            params![conversation_id, user_id, boundary, limit.clamp(1, 500)],
            |row| {
                Ok(LedgerItem {
                    id: row.get(0)?,
                    sequence: row.get(1)?,
                    source: row.get(2)?,
                    kind: row.get(3)?,
                    turn_id: row.get(4)?,
                    parent_item_id: row.get(5)?,
                    text_content: row.get(6)?,
                    payload_json: row.get(7)?,
                    content_sha256: row.get(8)?,
                    created_at: row.get(9)?,
                    recovered: row.get::<_, i64>(10)? == 1,
                    post_settlement: row.get::<_, i64>(11)? == 1,
                    content_blocks: Vec::new(),
                    content_blocks_truncated: false,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    items.reverse();
    content_blocks::attach_content_blocks(connection, &mut items)?;
    Ok(items)
}
