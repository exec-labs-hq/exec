//! Bounded owned worktree enumeration for native Canvas authorization.
use super::super::*;

impl Store {
    pub fn active_repository_worktrees(&self, user_id: &str) -> Result<Vec<Thread>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection.prepare(
            "SELECT thread.id,thread.repository_id,thread.title,thread.branch,thread.worktree_path,thread.last_active,thread.pinned,thread.created_at,thread.updated_at,thread.state,thread.archive_commit,thread.archived_at,thread.kind \
             FROM threads AS thread JOIN repositories AS repository ON repository.id=thread.repository_id \
             WHERE thread.user_id=?1 AND repository.user_id=?1 AND thread.kind='repository' \
               AND thread.deleted_at IS NULL AND thread.state='active' AND repository.deleted_at IS NULL \
             ORDER BY thread.last_active DESC,thread.id ASC LIMIT 200"
        ).map_err(db_error)?;
        let rows = statement
            .query_map([user_id], thread_from_row)
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }
}
