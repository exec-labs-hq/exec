use super::super::*;

impl Store {
    pub fn load_workspace(&self, user_id: &str) -> Result<WorkspaceStore, String> {
        let connection = self.lock_connection()?;
        let mut repositories_statement = connection
            .prepare(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE user_id=?1 AND deleted_at IS NULL ORDER BY updated_at DESC",
            )
            .map_err(db_error)?;
        let repositories = repositories_statement
            .query_map([user_id], repository_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;

        let mut threads_statement = connection
            .prepare(
                "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state,archive_commit,archived_at,kind \
                 FROM threads WHERE user_id=?1 AND kind='repository' AND deleted_at IS NULL AND state='active' ORDER BY last_active DESC",
            )
            .map_err(db_error)?;
        let threads = threads_statement
            .query_map([user_id], thread_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;

        Ok(WorkspaceStore {
            version: 2,
            repositories,
            threads,
        })
    }

    /// Soft-delete a repository and every workspace/conversation it owns in one
    /// transaction so a deleted repository cannot reappear through stale threads.
    pub fn soft_delete_repository(&self, user_id: &str, repository_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE repositories SET deleted_at=?1,updated_at=?1 WHERE id=?2 AND user_id=?3 AND deleted_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown repositories".into());
        }
        // Remove search documents while their external-content source rows are
        // still visible.  The timeline itself remains recoverable until an
        // explicit retention pass physically purges this tombstoned data.
        transaction
            .execute(
                "DELETE FROM conversation_search_fts WHERE rowid IN ( \
                   SELECT item.rowid FROM conversation_items AS item \
                   JOIN conversations AS conversation ON conversation.id=item.conversation_id \
                   JOIN threads AS thread ON thread.id=conversation.thread_id \
                   WHERE item.user_id=?1 AND thread.kind='repository' AND thread.repository_id=?2 \
                 )",
                params![user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE conversation_items SET deleted_at=?1 \
                 WHERE user_id=?2 AND deleted_at IS NULL AND conversation_id IN ( \
                   SELECT conversation.id FROM conversations AS conversation \
                   JOIN threads AS thread ON thread.id=conversation.thread_id \
                   WHERE conversation.user_id=?2 AND thread.kind='repository' AND thread.repository_id=?3 \
                 )",
                params![now, user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE threads SET deleted_at=?1,updated_at=?1 WHERE repository_id=?2 AND user_id=?3 AND kind='repository' AND deleted_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "DELETE FROM plan_worktree_bindings WHERE user_id=?1 AND thread_id IN ( \
                 SELECT id FROM threads WHERE repository_id=?2 AND user_id=?1 AND kind='repository')",
                params![user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "DELETE FROM plan_implementation_worktrees WHERE user_id=?1 AND thread_id IN ( \
                 SELECT id FROM threads WHERE repository_id=?2 AND user_id=?1 AND kind='repository')",
                params![user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE conversations SET deleted_at=?1,updated_at=?1 WHERE user_id=?2 AND deleted_at IS NULL AND thread_id IN (SELECT id FROM threads WHERE repository_id=?3 AND user_id=?2 AND kind='repository')",
                params![now, user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)
    }
}
