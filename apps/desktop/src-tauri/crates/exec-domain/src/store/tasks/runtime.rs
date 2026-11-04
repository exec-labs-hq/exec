use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};

impl Store {
    /// Validate that the caller is about to archive a currently visible
    /// standalone Task, before the runtime closes its coding session.
    pub fn task_archive_candidate(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<String, String> {
        let connection = self.lock_connection()?;
        let thread_id: Option<String> = connection
            .query_row(
                &format!(
                    "SELECT thread.id \
                 FROM conversations AS conversation \
                 JOIN threads AS thread ON thread.id = conversation.thread_id \
                 WHERE conversation.id = ?1 AND conversation.user_id = ?2 \
                   AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL \
                   AND thread.user_id = ?2 AND thread.kind = 'task' \
                   AND thread.state = 'active' AND thread.deleted_at IS NULL \
                   AND {}",
                    super::VISIBLE_TASK_CONVERSATION_SQL
                ),
                params![conversation_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        thread_id.ok_or_else(|| "unknown active Task".to_string())
    }

    pub fn live_task_scope_paths(&self) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT worktree_path FROM threads \
                 WHERE kind='task' AND state='active' AND deleted_at IS NULL",
            )
            .map_err(db_error)?;
        let paths = statement
            .query_map([], |row| row.get(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(paths)
    }
}
