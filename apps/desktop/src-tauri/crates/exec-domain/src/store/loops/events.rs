//! The timeline of one Loop Run: what Exec did and saw, oldest first.

use rusqlite::{params, Connection};

use super::super::db_error;

/// Events a Run keeps. The oldest are dropped first, so a Run that retries
/// forever cannot grow its own history without bound.
pub const MAX_RUN_EVENTS: i64 = 200;
const MAX_TEXT_CHARS: usize = 400;

/// Add one event to a Run's timeline inside the caller's transaction.
pub(in crate::store) fn append_event(
    connection: &Connection,
    run_id: &str,
    kind: &str,
    code: Option<&str>,
    text: &str,
    now_ms: i64,
) -> Result<(), String> {
    let text: String = text.chars().take(MAX_TEXT_CHARS).collect();
    connection
        .execute(
            "INSERT INTO loop_run_events(run_id,seq,at_ms,kind,code,text)
             VALUES(?1,(SELECT COALESCE(MAX(seq),0)+1 FROM loop_run_events WHERE run_id=?1),?2,?3,?4,?5)",
            params![run_id, now_ms, kind, code, text],
        )
        .map_err(db_error)?;
    connection
        .execute(
            "DELETE FROM loop_run_events WHERE run_id=?1 AND seq <=
               (SELECT MAX(seq) FROM loop_run_events WHERE run_id=?1) - ?2",
            params![run_id, MAX_RUN_EVENTS],
        )
        .map_err(db_error)?;
    Ok(())
}
