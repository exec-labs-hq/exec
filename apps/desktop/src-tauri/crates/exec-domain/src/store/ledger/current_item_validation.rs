use super::*;

pub fn validate_item_relations(
    transaction: &Transaction<'_>,
    mutation: &ItemMutation<'_>,
) -> Result<(), LedgerError> {
    if let Some(turn_id) = mutation.turn_id {
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM conversation_turns WHERE id=?1 AND conversation_id=?2)",
            params![turn_id, mutation.conversation_id],
            |row| row.get::<_, i64>(0).map(|value| value == 1),
        )?;
        if !exists {
            return Err(LedgerError::InvalidEvent(
                "current item references an unknown Exec turn".into(),
            ));
        }
    }
    if let Some(parent_id) = mutation.parent_item_id {
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM conversation_items WHERE id=?1 AND conversation_id=?2)",
            params![parent_id, mutation.conversation_id],
            |row| row.get::<_, i64>(0).map(|value| value == 1),
        )?;
        if !exists {
            return Err(LedgerError::InvalidEvent(
                "current item references an unknown parent item".into(),
            ));
        }
    }
    Ok(())
}

pub fn validate_immutable_current_item(
    existing: &ExistingCurrentItem,
    mutation: &ItemMutation<'_>,
) -> Result<(), LedgerError> {
    if existing.id != mutation.id
        || existing.turn_id.as_deref() != mutation.turn_id
        || existing.parent_item_id.as_deref() != mutation.parent_item_id
        || existing.source != mutation.source.as_str()
        || existing.kind != mutation.kind.as_str()
    {
        return Err(LedgerError::InvalidEvent(
            "higher revision attempted to change immutable current item identity".into(),
        ));
    }
    Ok(())
}
