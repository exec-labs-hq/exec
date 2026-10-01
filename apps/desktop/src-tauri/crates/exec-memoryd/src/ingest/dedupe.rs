//! Deduplication checking for incoming trajectory events.

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::{params, Connection, OptionalExtension};

pub fn is_event_duplicate(
    conn: &Connection,
    trajectory_id: &str,
    logical_key: &str,
    revision_hash: &str,
) -> Result<bool, MemoryProtocolError> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM trajectory_events WHERE trajectory_id = ?1 AND logical_key = ?2 AND revision_hash = ?3",
            params![trajectory_id, logical_key, revision_hash],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    Ok(existing.is_some())
}
