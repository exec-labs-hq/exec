//! Readable session titles from the first request a person typed.

use exec_memory_protocol::{errors::MemoryProtocolError, types::TrajectoryRecord};
use rusqlite::{params, Connection};

use crate::db::session_text::{one_line, person_request};

/// User messages examined per session; injected context usually comes first.
const CANDIDATE_MESSAGES: i64 = 6;
const MAX_SUMMARY_CHARS: usize = 120;

pub(super) fn attach_summaries(
    conn: &Connection,
    records: &mut [TrajectoryRecord],
) -> Result<(), MemoryProtocolError> {
    if records.is_empty() {
        return Ok(());
    }
    let mut statement = conn
        .prepare_cached(
            "SELECT content_redacted FROM trajectory_events
             WHERE trajectory_id = ?1 AND is_active = 1 AND role = 'user' AND content_redacted IS NOT NULL
             ORDER BY sequence ASC LIMIT ?2",
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    for record in records.iter_mut() {
        let messages = statement
            .query_map(params![record.id, CANDIDATE_MESSAGES], |row| {
                row.get::<_, String>(0)
            })
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        for message in messages {
            let message = message.map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            if let Some(request) = person_request(&message) {
                record.summary = Some(one_line(&request, MAX_SUMMARY_CHARS));
                break;
            }
        }
    }
    Ok(())
}
