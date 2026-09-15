use super::*;

/// The Thread id a Loop's workspace is reserved under, when it has none yet.
///
/// Derived from the Loop id so a retry after a crash addresses the same
/// workspace without having to infer ownership from a directory name, and so
/// every Run of the Loop arrives at the same one. Only a proposal: the
/// reservation row is written first and is the authority, because a Loop whose
/// workspace predates this naming keeps the directory it already has.
pub fn loop_workspace_thread_id(loop_id: &str) -> String {
    format!("loop-{loop_id}")
}

/// Exponential backoff with a ceiling. Deterministic; the caller adds jitter, so
/// this stays testable.
pub fn backoff_ms(attempt: i64) -> i64 {
    let exponent = attempt.clamp(0, 16) as u32;
    (1_000i64)
        .saturating_mul(2i64.saturating_pow(exponent))
        .min(MAX_BACKOFF_MS)
}

pub fn read_loop(
    connection: &Connection,
    user_id: &str,
    loop_id: &str,
) -> Result<Option<LoopRecord>, String> {
    connection
        .query_row(
            &format!(
                "SELECT {LOOP_COLUMNS} FROM loops \
                 WHERE id = ?1 AND user_id = ?2 AND deleted_at_ms IS NULL"
            ),
            params![loop_id, user_id],
            loop_from_row,
        )
        .optional()
        .map_err(db_error)
}

pub fn read_loop_including_deleted(
    connection: &Connection,
    user_id: &str,
    loop_id: &str,
) -> Result<Option<LoopRecord>, String> {
    connection
        .query_row(
            &format!("SELECT {LOOP_COLUMNS} FROM loops WHERE id = ?1 AND user_id = ?2"),
            params![loop_id, user_id],
            loop_from_row,
        )
        .optional()
        .map_err(db_error)
}

pub fn read_run(
    connection: &Connection,
    user_id: &str,
    run_id: &str,
) -> Result<Option<RunRecord>, String> {
    connection
        .query_row(
            &format!("SELECT {RUN_COLUMNS} FROM loop_runs WHERE id = ?1 AND user_id = ?2"),
            params![run_id, user_id],
            run_from_row,
        )
        .optional()
        .map_err(db_error)
}

pub fn collect_ids(
    connection: &Connection,
    sql: &str,
    parameters: impl rusqlite::Params,
) -> Result<Vec<String>, String> {
    let mut statement = connection.prepare(sql).map_err(db_error)?;
    let rows = statement
        .query_map(parameters, |row| row.get(0))
        .map_err(db_error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
}

/// A Project the person removed still has rows pointing at it, because removal
/// is a tombstone rather than a delete. Admission has to ask, or a Loop keeps
/// creating worktrees inside a Project its owner believes is gone.
pub fn require_live_project(
    connection: &Connection,
    user_id: &str,
    project_id: &str,
) -> Result<(), String> {
    let live: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM repositories \
             WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL)",
            params![project_id, user_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if live {
        Ok(())
    } else {
        Err("That Project is no longer available on this Mac.".to_string())
    }
}

pub fn project_is_live(
    connection: &Connection,
    user_id: &str,
    project_id: &str,
) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM repositories \
             WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL)",
            params![project_id, user_id],
            |row| row.get(0),
        )
        .map_err(db_error)
}
