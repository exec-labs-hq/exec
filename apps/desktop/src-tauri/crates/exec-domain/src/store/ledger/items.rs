use super::*;

impl Store {
    /// Append one canonical item.
    ///
    /// This is the single atomic unit of durable history. In one
    /// `BEGIN IMMEDIATE` transaction it deduplicates a replayed native event,
    /// allocates the next sequence, writes the canonical row, maintains the
    /// search index, and advances the thread's restore pointer. A crash at any
    /// point yields zero or one complete item, never a partial one.
    pub fn append_item(&self, item: AppendItem<'_>) -> Result<AppendOutcome, LedgerError> {
        validate_append_item(&item)?;
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let outcome = append_item_in_transaction(&transaction, &item)?;
        transaction.commit()?;
        Ok(outcome)
    }

    /// Insert or replace one V2 logical item's current state.
    ///
    /// Canonical identity lookup, revision arbitration, sequence allocation,
    /// search maintenance, and turn-integrity marking share one transaction.
    /// No receipt row or historical revision is created.
    pub fn upsert_current_item(
        &self,
        mutation: ItemMutation<'_>,
    ) -> Result<UpsertResult, LedgerError> {
        let mut mutation = mutation;
        validate_item_mutation(&mutation)?;
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        mutation.post_settlement = mutation
            .turn_id
            .map(|turn_id| turn_is_terminal(&transaction, turn_id))
            .transpose()?
            .unwrap_or(false);
        let payload_sha256 = canonical_item_payload_hash(&mutation)?;
        let result = upsert_current_item_in_transaction(&transaction, &mutation, &payload_sha256)?;
        if mutation.kind == ItemKind::AssistantMessage {
            if let Some(turn_id) = mutation.turn_id {
                recompute_output_disposition(&transaction, turn_id)?;
            }
        }
        transaction.commit()?;
        Ok(result)
    }
}
