use rusqlite::params;

use super::super::{db_error, Store};

impl Store {
    /// Every batch this account owns whose reviewers have all finished, as
    /// `(batch id, worktree path, tree object)`.
    ///
    /// The set whose Git pins and exports have nothing left to protect. Used by
    /// restart recovery, which is the only moment a pin created by a process
    /// that no longer exists can still be found and removed.
    pub fn settled_workspace_review_batches(
        &self,
        user_id: &str,
    ) -> Result<Vec<(String, String, String)>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT b.id, t.worktree_path, b.tree_oid \
                 FROM workspace_review_batches b \
                 JOIN threads t ON t.id = b.thread_id \
                 WHERE b.user_id=?1 \
                   AND NOT EXISTS ( \
                     SELECT 1 FROM workspace_review_runs r \
                     WHERE r.batch_id = b.id AND r.state IN ('queued','running') \
                   ) \
                 ORDER BY b.created_at",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Every batch one worktree owns, as `(batch id, tree object)`.
    ///
    /// A lifecycle action needs these before the rows disappear: the on-disk
    /// export and the Git pin are named by them, and once the row is gone
    /// nothing knows which directory or which ref belonged to whom.
    ///
    /// The rows themselves need no explicit deletion. `thread_id` and
    /// `repository_id` cascade in the schema, and so does every child table, so
    /// archiving a worktree or unregistering a repository removes its review
    /// history declaratively rather than through application code that could
    /// forget a table.
    pub fn workspace_review_batches_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Vec<(String, String)>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id,tree_oid FROM workspace_review_batches \
                 WHERE user_id=?1 AND thread_id=?2 ORDER BY created_at",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, thread_id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Every cleanup obligation one worktree owns, including a capture that
    /// failed before it could create a durable workspace batch. Destructive
    /// lifecycle actions use this alongside batch rows, because both name Git
    /// refs that must be removed while the repository remains reachable.
    pub fn workspace_review_cleanups_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Vec<(String, Option<String>)>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT batch_id,tree_oid FROM workspace_review_cleanup_operations \
                 WHERE user_id=?1 AND thread_id=?2 ORDER BY created_at,batch_id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, thread_id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Every worktree in one repository that owns at least one review, as
    /// `(thread id, worktree path)`.
    ///
    /// Unregistering a repository has to release the same resources archiving a
    /// worktree does - live reviewers, exported source, pinned trees - and this
    /// is the only query that can still name them while the repository is
    /// reachable.
    pub fn workspace_review_worktrees_for_repository(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Vec<(String, String)>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT t.id,t.worktree_path FROM threads t \
                 WHERE t.user_id=?1 AND t.repository_id=?2 AND ( \
                   EXISTS(SELECT 1 FROM workspace_review_batches b \
                          WHERE b.user_id=t.user_id AND b.thread_id=t.id) \
                   OR EXISTS(SELECT 1 FROM workspace_review_cleanup_operations c \
                             WHERE c.user_id=t.user_id AND c.thread_id=t.id) \
                 ) ORDER BY t.id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, repository_id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Settle every unfinished reviewer in one worktree's reviews.
    ///
    /// Used by a destructive lifecycle action, which must not leave a run that
    /// no process is driving looking permanently in progress.
    pub fn interrupt_workspace_reviews_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
        reason_code: &str,
    ) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.lock_connection()?
            .execute(
                "UPDATE workspace_review_runs \
                 SET state='failed', reason_code=?3, completed_at=?4 \
                 WHERE state IN ('queued','running') AND batch_id IN ( \
                   SELECT id FROM workspace_review_batches WHERE user_id=?1 AND thread_id=?2 \
                 )",
                params![user_id, thread_id, reason_code, now],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
