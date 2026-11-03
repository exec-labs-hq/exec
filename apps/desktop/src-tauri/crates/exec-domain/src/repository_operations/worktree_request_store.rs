//! Durable, immutable arguments of a worktree creation request.
//!
//! V73 owns the schema; these operations reserve and read one immutable request.

use super::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Row {
    pub(super) repository_id: String,
    pub(super) title: String,
    pub(super) thread_id: String,
}

/// Insert the request if new, then return the row that now owns the key.
pub(super) fn reserve_row(
    store: &Store,
    user_id: &str,
    request_id: &str,
    wanted: &Row,
) -> Result<Row, ServiceError> {
    let connection = store.lock_connection().map_err(|_| db_error())?;
    connection
        .execute(
            "INSERT OR IGNORE INTO worktree_creation_requests( \
               user_id,request_id,repository_id,title,thread_id,created_at_ms \
             ) VALUES(?1,?2,?3,?4,?5,?6)",
            rusqlite::params![
                user_id,
                request_id,
                wanted.repository_id,
                wanted.title,
                wanted.thread_id,
                chrono::Utc::now().timestamp_millis(),
            ],
        )
        .map_err(|_| db_error())?;
    connection
        .query_row(
            "SELECT repository_id,title,thread_id FROM worktree_creation_requests \
             WHERE user_id=?1 AND request_id=?2",
            rusqlite::params![user_id, request_id],
            |row| {
                Ok(Row {
                    repository_id: row.get(0)?,
                    title: row.get(1)?,
                    thread_id: row.get(2)?,
                })
            },
        )
        .map_err(|_| db_error())
}
