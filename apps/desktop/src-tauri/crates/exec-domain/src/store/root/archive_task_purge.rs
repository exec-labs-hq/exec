//! A personal archive owns one exclusive, confirmed-quiescent native scope.
use super::super::{db_error, thread_from_row, Thread};
use rusqlite::{params, Connection, OptionalExtension};

pub(super) fn personal_scope(
    connection: &Connection,
    user: &str,
    thread: &str,
    conversation: &str,
) -> Result<Option<Thread>, String> {
    let personal: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?1 AND user_id=?2
          AND thread_id=?3 AND purpose='personal' AND archived_at IS NOT NULL AND deleted_at IS NULL)",
        params![conversation,user,thread], |row| row.get(0)).map_err(db_error)?;
    if !personal {
        return Ok(None);
    }
    let exclusive: bool = connection
        .query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM runs WHERE thread_id=?2
          AND (user_id<>?1 OR parent_conversation_id IS NOT ?3))
        AND NOT EXISTS(SELECT 1 FROM conversations AS chat WHERE chat.thread_id=?2
          AND (chat.user_id<>?1 OR (chat.id<>?3 AND NOT EXISTS(
            SELECT 1 FROM orchestration_worker_attempts AS attempt
            JOIN orchestration_workers AS worker ON worker.id=attempt.worker_id
            JOIN runs AS run ON run.id=worker.run_id
            WHERE attempt.child_conversation_id=chat.id AND run.user_id=?1
              AND run.thread_id=?2 AND run.parent_conversation_id=?3))))",
            params![user, thread, conversation],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if !exclusive
        || !crate::store::orchestration::personal_archive_ready(connection, user, conversation)?
    {
        return Err("Personal task work is still in use.".into());
    }
    connection
        .query_row(
            "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,
          created_at,updated_at,state,archive_commit,archived_at,kind FROM threads
          WHERE id=?1 AND user_id=?2 AND kind='task' AND repository_id IS NULL
            AND branch='' AND state='active' AND deleted_at IS NULL",
            params![thread, user],
            thread_from_row,
        )
        .optional()
        .map_err(db_error)?
        .map(Some)
        .ok_or_else(|| "Personal task scope is unavailable.".into())
}
