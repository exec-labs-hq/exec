//! Full FTS re-indexing for memory_fts and trajectory_fts.

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::TransactionBehavior;

use crate::db::DbHandle;

pub async fn run_full_reindex(db: &DbHandle) -> Result<(), MemoryProtocolError> {
    db.with_write(|conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        tx.execute("DELETE FROM memory_fts", [])
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        tx.execute(
            "INSERT INTO memory_fts (memory_id, title, body, search_tokens)
             SELECT id,
                    title,
                    body,
                    TRIM(COALESCE(labels, '') || ' ' || COALESCE(applies_when, '') || ' ' || COALESCE(refs_json, ''))
             FROM memories WHERE status IN ('active', 'archived')",
            [],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        tx.execute("DELETE FROM trajectory_fts", [])
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        tx.execute(
            "INSERT INTO trajectory_fts (trajectory_id, event_id, title, content_text)
             SELECT trajectory_id, id, COALESCE(tool_name, event_kind), COALESCE(content_redacted, '')
             FROM trajectory_events WHERE is_active = 1",
            [],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        tx.commit()
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        Ok(())
    })
    .await
}
