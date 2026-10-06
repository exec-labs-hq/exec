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
            "WITH protected(seq) AS (
               SELECT seq FROM loop_run_events WHERE run_id=?1 AND
                 (kind='private_close_budget' OR seq=(SELECT MIN(seq) FROM loop_run_events
                   WHERE run_id=?1 AND kind='note' AND code='close_failed')))
             DELETE FROM loop_run_events WHERE run_id=?1 AND seq NOT IN (
               SELECT seq FROM protected UNION SELECT seq FROM (
                 SELECT seq FROM loop_run_events WHERE run_id=?1 AND seq NOT IN (SELECT seq FROM protected)
                 ORDER BY seq DESC LIMIT MAX(0,?2-(SELECT COUNT(*) FROM protected))))",
            params![run_id, MAX_RUN_EVENTS],
        )
        .map_err(db_error)?;
    Ok(())
}

/// Apply the same protected retention policy to a thread's Run history in one
/// set operation. Archive and restore can include many historical Runs.
pub(in crate::store) fn prune_workspace_events(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
) -> Result<(), String> {
    connection
        .execute(
            "WITH owned(id) AS (SELECT id FROM runs WHERE user_id=?1 AND thread_id=?2),
         protected(run_id,seq) AS (
           SELECT run_id,seq FROM loop_run_events AS event WHERE run_id IN owned AND
             (kind='private_close_budget' OR seq=(SELECT MIN(seq) FROM loop_run_events
               WHERE run_id=event.run_id AND kind='note' AND code='close_failed'))),
         ordinary AS (
           SELECT run_id,seq,ROW_NUMBER() OVER(PARTITION BY run_id ORDER BY seq DESC) AS recency
           FROM loop_run_events AS event WHERE run_id IN owned AND NOT EXISTS(
             SELECT 1 FROM protected WHERE run_id=event.run_id AND seq=event.seq))
         DELETE FROM loop_run_events WHERE (run_id,seq) IN (
           SELECT run_id,seq FROM ordinary AS event WHERE recency > MAX(0,?3-(
             SELECT COUNT(*) FROM protected WHERE run_id=event.run_id)))",
            params![user_id, thread_id, MAX_RUN_EVENTS],
        )
        .map_err(db_error)?;
    Ok(())
}
