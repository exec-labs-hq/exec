use super::*;

impl Store {
    /// Replay a conversation's history in canonical order.
    ///
    /// `after_sequence` lets a reconnecting UI fetch only what it is missing
    /// instead of the whole transcript.
    pub fn conversation_timeline(
        &self,
        user_id: &str,
        conversation_id: &str,
        after_sequence: i64,
        limit: i64,
    ) -> Result<Vec<LedgerItem>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        conversation_timeline_from_connection(
            &guard,
            user_id,
            conversation_id,
            after_sequence,
            limit,
        )
    }

    /// Read the page immediately before a canonical sequence boundary.
    ///
    /// SQL walks the sequence index backwards and this projection returns the
    /// selected rows in chronological order. Revisions never consume a slot
    /// because V2 stores one row per logical item.
    pub fn conversation_timeline_before(
        &self,
        user_id: &str,
        conversation_id: &str,
        before_sequence: Option<i64>,
        limit: i64,
    ) -> Result<Vec<LedgerItem>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        conversation_timeline_before_from_connection(
            &guard,
            user_id,
            conversation_id,
            before_sequence,
            limit,
        )
    }

    pub fn conversation_turns(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Vec<LedgerTurn>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        conversation_turns_from_connection(&guard, user_id, conversation_id)
    }
}
