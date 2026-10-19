//! Stable chat fingerprints for checkpoint invalidation and reprocessing.

use crate::fingerprint::chat_fingerprint as fingerprint;

pub fn chat_fingerprint(events: &[(String, String)]) -> String {
    fingerprint(events)
}

/// Hash only event identities and revisions; never load chat content for controls.
pub fn current(
    conn: &rusqlite::Connection,
    trajectory_id: &str,
) -> Result<String, exec_memory_protocol::MemoryProtocolError> {
    let mut statement = conn
        .prepare(
            "SELECT logical_key, revision_hash FROM trajectory_events
         WHERE trajectory_id = ?1 AND is_active = 1 ORDER BY sequence ASC",
        )
        .map_err(internal)?;
    let events = statement
        .query_map([trajectory_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(internal)?
        .collect::<Result<Vec<(String, String)>, _>>()
        .map_err(internal)?;
    Ok(chat_fingerprint(&events))
}

fn internal(error: rusqlite::Error) -> exec_memory_protocol::MemoryProtocolError {
    exec_memory_protocol::MemoryProtocolError::Internal(error.to_string())
}
