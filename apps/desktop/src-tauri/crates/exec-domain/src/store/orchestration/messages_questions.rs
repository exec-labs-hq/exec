//! Open questions: which are waiting for an answer, and how they stop waiting.
//!
//! A question is open while `resolved_at_ms` is null. It is resolved by exactly
//! one of an answer, its expiry, its asker being stopped, or its asker's attempt
//! being replaced by a retry, so a stale question can never keep an agent
//! `asking` and a resolved one can never be answered.

use rusqlite::{params, Connection};

use super::message_rows::{read_message, MessageRow, COLUMNS};
use crate::orchestration::message::Resolution;
use crate::store::db_error;

/// Questions addressed to `to_worker_id` that still wait for an answer, oldest first.
pub fn open_questions_to(
    connection: &Connection,
    to_worker_id: &str,
) -> Result<Vec<MessageRow>, String> {
    connection
        .prepare(&format!(
            "SELECT {COLUMNS} FROM orchestration_messages
             WHERE to_worker_id = ?1 AND kind = 'question' AND resolved_at_ms IS NULL
             ORDER BY run_seq"
        ))
        .map_err(db_error)?
        .query_map(params![to_worker_id], read_message)
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)
}

/// How many questions the agent at `from_path` has asked that still wait.
pub fn count_open_questions_from(
    connection: &Connection,
    run_id: &str,
    from_path: &str,
) -> Result<i64, String> {
    connection
        .query_row(
            "SELECT COUNT(*) FROM orchestration_messages
             WHERE run_id = ?1 AND from_path = ?2 AND kind = 'question' AND resolved_at_ms IS NULL",
            params![run_id, from_path],
            |row| row.get(0),
        )
        .map_err(db_error)
}

/// Close one question. `false` when it is not a question or is already closed,
/// which is how a second answer learns it came too late.
pub fn resolve_question(
    connection: &Connection,
    message_id: &str,
    resolution: Resolution,
    now_ms: i64,
) -> Result<bool, String> {
    let changed = connection
        .execute(
            "UPDATE orchestration_messages SET resolved_at_ms = ?2, resolution = ?3
             WHERE message_id = ?1 AND kind = 'question' AND resolved_at_ms IS NULL",
            params![message_id, now_ms, resolution.as_str()],
        )
        .map_err(db_error)?;
    Ok(changed == 1)
}

/// Close every open question the agent at `from_path` asked, because it was
/// stopped or its attempt was replaced.
pub fn resolve_questions_from(
    connection: &Connection,
    run_id: &str,
    from_path: &str,
    resolution: Resolution,
    now_ms: i64,
) -> Result<usize, String> {
    connection
        .execute(
            "UPDATE orchestration_messages SET resolved_at_ms = ?3, resolution = ?4
             WHERE run_id = ?1 AND from_path = ?2 AND kind = 'question' AND resolved_at_ms IS NULL",
            params![run_id, from_path, now_ms, resolution.as_str()],
        )
        .map_err(db_error)
}

/// Close every open question Exec asked on behalf of `about_worker_id`, such as
/// a terminal agent's permission prompt, because that worker is no longer there.
pub fn resolve_questions_about(
    connection: &Connection,
    run_id: &str,
    about_worker_id: &str,
    resolution: Resolution,
    now_ms: i64,
) -> Result<usize, String> {
    connection
        .execute(
            "UPDATE orchestration_messages SET resolved_at_ms = ?3, resolution = ?4
             WHERE run_id = ?1 AND about_worker_id = ?2 AND kind = 'question'
               AND resolved_at_ms IS NULL",
            params![run_id, about_worker_id, now_ms, resolution.as_str()],
        )
        .map_err(db_error)
}
