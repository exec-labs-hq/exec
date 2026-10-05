//! Atomic terminal receipt for archive completion and deliberate restoration.

use super::super::super::db_error;
use super::super::events::MAX_RUN_EVENTS;
use rusqlite::{params, Connection};

/// Call inside the same transaction that archives or restores an owned thread.
/// A newer event fences an in-flight reconciler response and makes restoration
/// terminal even when the previous process lost its operation registry.
pub(in crate::store) fn complete_workspace_archive(
    db: &Connection,
    user_id: &str,
    thread_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    db.execute(r#"
      INSERT INTO loop_run_events(run_id,seq,at_ms,kind,code,text)
      SELECT run.id,(SELECT COALESCE(MAX(seq),0)+1 FROM loop_run_events WHERE run_id=run.id),
        ?3,'archive','archive_done',json_object(
          'stage','done',
          'attempt',CASE WHEN json_valid(event.text) THEN CASE
            WHEN json_type(event.text,'$.attempt')='integer' AND json_extract(event.text,'$.attempt') BETWEEN 0 AND 3
            THEN json_extract(event.text,'$.attempt') ELSE 0 END ELSE 0 END,
          'attempt_at_ms',CASE WHEN json_valid(event.text) THEN CASE
            WHEN json_type(event.text,'$.attempt_at_ms')='integer'
            THEN json_extract(event.text,'$.attempt_at_ms') ELSE ?3 END ELSE ?3 END,
          'not_before_ms',?3,
          'operation_id',CASE WHEN json_valid(event.text) THEN CASE
            WHEN json_type(event.text,'$.operation_id')='text'
              AND length(json_extract(event.text,'$.operation_id')) BETWEEN 1 AND 128
              AND json_extract(event.text,'$.operation_id') NOT GLOB '*[^A-Za-z0-9_-]*'
            THEN json_extract(event.text,'$.operation_id') ELSE NULL END ELSE NULL END)
      FROM runs AS run
      JOIN loops AS lp ON lp.id=run.loop_id AND lp.user_id=run.user_id
      JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
        AND thread.repository_id=run.repository_id AND thread.kind='repository' AND thread.deleted_at IS NULL
      JOIN repositories AS repo ON repo.id=run.repository_id AND repo.user_id=run.user_id AND repo.deleted_at IS NULL
      LEFT JOIN loop_run_events AS event ON event.run_id=run.id AND event.seq=(
        SELECT MAX(seq) FROM loop_run_events WHERE run_id=run.id AND kind='archive')
      WHERE run.user_id=?1 AND run.thread_id=?2 AND run.phase='settled'
        AND run.outcome='succeeded' AND run.verdict='achieved' AND run.pursuit_id IS NOT NULL
        AND CASE WHEN json_valid(event.text) THEN json_extract(event.text,'$.stage') IS NOT 'done' ELSE 1 END
    "#, params![user_id, thread_id, now_ms]).map_err(db_error)?;
    // The terminal receipt is the newest event, so pruning retains it while
    // preserving the existing finite Run timeline limit.
    db.execute(
        "DELETE FROM loop_run_events WHERE run_id IN (
           SELECT id FROM runs WHERE user_id=?1 AND thread_id=?2)
         AND seq <= (SELECT MAX(recent.seq) FROM loop_run_events AS recent
                     WHERE recent.run_id=loop_run_events.run_id)-?3",
        params![user_id, thread_id, MAX_RUN_EVENTS],
    )
    .map_err(db_error)?;
    Ok(())
}
