//! Derived sidebar provenance. A stale or foreign relationship confers no route.
use super::super::{db_error, Thread};
use super::workspace_types::LoopThreadInfo;
use rusqlite::{params, Connection, OptionalExtension};

pub(super) fn enrich(
    connection: &Connection,
    user: &str,
    thread: &mut Thread,
) -> Result<(), String> {
    thread.loop_info = connection.query_row(
        "SELECT lp.id,lp.name,run.id,run.phase,
          lp.archived_at_ms IS NULL AND run.pause_code IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM runs later WHERE later.user_id=run.user_id AND later.loop_id=run.loop_id AND later.resumes_pursuit_id=run.pursuit_id)
         FROM runs run JOIN loops lp ON lp.id=run.loop_id AND lp.user_id=run.user_id
         JOIN repositories repo ON repo.id=lp.repository_id AND repo.user_id=run.user_id AND repo.deleted_at IS NULL
         WHERE run.thread_id=?1 AND run.user_id=?2 AND lp.repository_id=?3
         ORDER BY run.created_at_ms DESC,run.attempt_no DESC,run.id DESC LIMIT 1",
        params![thread.id,user,thread.repository_id], |row| Ok(LoopThreadInfo {
            loop_id: row.get(0)?, loop_name: row.get(1)?, loop_run_id: row.get(2)?,
            loop_run_phase: row.get(3)?, loop_needs_human: row.get(4)?,
        })).optional().map_err(db_error)?;
    Ok(())
}
