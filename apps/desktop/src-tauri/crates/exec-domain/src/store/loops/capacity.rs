use super::*;

pub const EXECUTING_PREDICATE: &str = "(status IN ('preparing', 'ready') \
     AND NOT (status = 'ready' AND deadline_at_ms IS NOT NULL AND deadline_at_ms <= ?1))";

/// Runs waiting for an execution slot. Bounded separately, and far higher,
/// because waiting costs nothing but forgetting costs a person their work.
pub const WAITING_PREDICATE: &str = "status = 'queued'";

pub fn count_runs(
    connection: &Connection,
    scope_column: &str,
    scope_id: &str,
    predicate: &str,
    now_ms: i64,
) -> Result<i64, String> {
    connection
        .query_row(
            &format!("SELECT COUNT(*) FROM loop_runs WHERE {scope_column} = ?2 AND {predicate}"),
            params![now_ms, scope_id],
            |row| row.get(0),
        )
        .map_err(db_error)
}

pub fn host_executing(connection: &Connection, user_id: &str, now_ms: i64) -> Result<i64, String> {
    count_runs(connection, "user_id", user_id, EXECUTING_PREDICATE, now_ms)
}

pub fn project_waiting(connection: &Connection, project_id: &str) -> Result<i64, String> {
    count_runs(
        connection,
        "repository_id",
        project_id,
        WAITING_PREDICATE,
        0,
    )
}

pub fn host_waiting(connection: &Connection, user_id: &str) -> Result<i64, String> {
    count_runs(connection, "user_id", user_id, WAITING_PREDICATE, 0)
}

// ---------------------------------------------------------------------------
