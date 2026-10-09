//! Unfinished approvals own their candidate until their durable effects complete.

use super::internal;
use crate::db::write_operations::Intent;
use exec_memory_protocol::MemoryProtocolError;
use rusqlite::Connection;

/// Called under the runtime writer lock before any new review mutation is published.
/// Exact operation retries resume before this check, preserving their saved request.
pub(super) fn require_unowned(
    conn: &Connection,
    candidate: &str,
) -> Result<(), MemoryProtocolError> {
    let mut stmt = conn
        .prepare("SELECT intent_json FROM memory_write_operations WHERE state IN ('prepared','conflict')")
        .map_err(internal)?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(internal)?;
    for row in rows {
        let intent: Intent = serde_json::from_str(&row.map_err(internal)?).map_err(internal)?;
        if intent.effects.candidate_id.as_deref() == Some(candidate) {
            return Err(MemoryProtocolError::Conflict(
                "Finish recovering this lesson's approval before changing it".into(),
            ));
        }
    }
    Ok(())
}
