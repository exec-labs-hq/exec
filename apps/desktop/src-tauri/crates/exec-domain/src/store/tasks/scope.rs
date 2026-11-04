use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::{db_error, thread_from_row, Store, Thread, ThreadKind};
use super::sql::PERSONAL_TASK_THREAD_SQL;

impl Store {
    pub fn task_scope(&self, user_id: &str) -> Result<Option<Thread>, String> {
        let connection = self.lock_connection()?;
        select_task_scope(&connection, user_id)
    }

    /// Insert the caller's candidate Task scope without replacing a concurrent
    /// winner. The bool is true only when this candidate owns the durable row.
    pub fn ensure_task_scope(
        &self,
        user_id: &str,
        candidate: &Thread,
    ) -> Result<(Thread, bool), String> {
        require_new_task_scope(candidate)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if let Some(existing) = select_task_scope(&transaction, user_id)? {
            return Ok((existing, false));
        }
        let inserted = transaction
            .execute(
                "INSERT INTO threads( \
                   id,repository_id,user_id,title,pinned,last_active,created_at,updated_at, \
                   branch,worktree_path,state,archive_commit,archived_at,kind \
                 ) VALUES(?1,NULL,?2,?3,0,?4,?5,?6,'',?7,'active',NULL,NULL,'task') \
                 ON CONFLICT DO NOTHING",
                params![
                    candidate.id,
                    user_id,
                    candidate.title,
                    candidate.last_active,
                    candidate.created_at,
                    candidate.updated_at,
                    candidate.worktree_path,
                ],
            )
            .map_err(db_error)?
            == 1;
        let scope = select_task_scope(&transaction, user_id)?
            .ok_or_else(|| "Task scope could not be created".to_string())?;
        transaction.commit().map_err(db_error)?;
        Ok((scope, inserted))
    }
}

fn require_new_task_scope(thread: &Thread) -> Result<(), String> {
    if thread.kind != ThreadKind::Task
        || thread.repository_id.is_some()
        || !thread.branch.is_empty()
        || thread.worktree_path.is_empty()
        || thread.state != "active"
    {
        return Err("invalid Task scope".to_string());
    }
    Ok(())
}

/// The legacy shared scope: the oldest owned Task thread that is not a personal
/// chat's thread. Personal chat scopes are never selected.
pub(super) fn select_task_scope(
    connection: &rusqlite::Connection,
    user_id: &str,
) -> Result<Option<Thread>, String> {
    connection
        .query_row(
            &format!(
                "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned, \
                    created_at,updated_at,state,archive_commit,archived_at,kind \
             FROM threads AS thread \
             WHERE user_id=?1 AND kind='task' AND state='active' \
               AND deleted_at IS NULL AND NOT {PERSONAL_TASK_THREAD_SQL} \
             ORDER BY created_at,id LIMIT 1"
            ),
            params![user_id],
            thread_from_row,
        )
        .optional()
        .map_err(db_error)
}
