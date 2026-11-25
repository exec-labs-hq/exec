use super::super::*;
use serde::Serialize;

/// The last explicitly selected worktree, scoped to one account and project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryUserNavigation {
    pub user_id: String,
    pub repository_id: String,
    pub last_user_thread_id: String,
    pub selected_at_ms: i64,
    pub revision: i64,
}

impl Store {
    /// Call only for an explicit user open, select, send or Continue action.
    /// Record workspace activity with the selection. Keep the chat's activity
    /// timestamp stable so opening a workspace does not reorder conversations.
    pub fn record_repository_user_navigation(
        &self,
        user_id: &str,
        repository_id: &str,
        thread_id: &str,
        selected_at_ms: i64,
    ) -> Result<RepositoryUserNavigation, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let navigation = transaction
            .query_row(
                "INSERT INTO repository_user_navigation(
               user_id,repository_id,last_user_thread_id,selected_at_ms,revision)
             SELECT thread.user_id,thread.repository_id,thread.id,?4,1
             FROM threads AS thread JOIN repositories AS repository
               ON repository.id=thread.repository_id AND repository.user_id=thread.user_id
             WHERE thread.user_id=?1 AND thread.repository_id=?2 AND thread.id=?3
               AND thread.kind='repository' AND thread.state='active'
               AND thread.deleted_at IS NULL AND repository.deleted_at IS NULL
             ON CONFLICT(user_id,repository_id) DO UPDATE SET
               last_user_thread_id=excluded.last_user_thread_id,
               selected_at_ms=excluded.selected_at_ms,
               revision=repository_user_navigation.revision+1
             RETURNING user_id,repository_id,last_user_thread_id,selected_at_ms,revision",
                params![user_id, repository_id, thread_id, selected_at_ms],
                |row| {
                    Ok(RepositoryUserNavigation {
                        user_id: row.get(0)?,
                        repository_id: row.get(1)?,
                        last_user_thread_id: row.get(2)?,
                        selected_at_ms: row.get(3)?,
                        revision: row.get(4)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)?
            .ok_or_else(|| "Project workspace is unavailable.".to_string())?;
        let selected_at_seconds = selected_at_ms / 1000;
        transaction
            .execute(
                "UPDATE threads SET updated_at = ?3
                 WHERE id = ?1 AND user_id = ?2 AND updated_at < ?3",
                params![thread_id, user_id, selected_at_seconds],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(navigation)
    }

    /// Resolve only the selected owned active repository worktree.
    /// A missing or ineligible pointer is an explicit recovery case, never a fallback.
    pub fn resolve_repository_user_navigation(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Option<Thread>, String> {
        self.lock_connection()?.query_row(
            "SELECT thread.id,thread.repository_id,thread.title,thread.branch,thread.worktree_path,
                    thread.last_active,thread.pinned,thread.created_at,thread.updated_at,
                    thread.state,thread.archive_commit,thread.archived_at,thread.kind
             FROM repository_user_navigation AS navigation
             JOIN threads AS thread ON thread.id=navigation.last_user_thread_id
               AND thread.user_id=navigation.user_id AND thread.repository_id=navigation.repository_id
             JOIN repositories AS repository ON repository.id=thread.repository_id
               AND repository.user_id=navigation.user_id
             WHERE navigation.user_id=?1 AND navigation.repository_id=?2
               AND thread.kind='repository' AND thread.state='active'
               AND thread.deleted_at IS NULL AND repository.deleted_at IS NULL",
            params![user_id, repository_id],
            thread_from_row,
        ).optional().map_err(db_error)
    }
}
