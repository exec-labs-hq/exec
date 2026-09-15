use super::super::*;

impl Store {
    pub fn repository(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Option<Repository>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![repository_id, user_id],
                repository_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// Resolve a repository as a read-only local-observation target.
    ///
    /// A soft-deleted repository must stay absent from the workspace and must
    /// never be restored by a reporting request. Its locally recorded path is
    /// nevertheless still useful for safely matching coding-agent history by
    /// Git identity while the checkout exists. This narrow lookup is therefore
    /// intentionally separate from [`Self::repository`].
    pub fn observation_repository(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Option<Repository>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE id=?1 AND user_id=?2",
                params![repository_id, user_id],
                repository_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// Return every named project a local observation may be attributed to.
    ///
    /// Tombstoned projects are excluded on purpose: a person who deleted a
    /// project must not see its name resurface in an All Projects report. Their
    /// activity is still shown, but through the opaque local-workspace
    /// projection instead of a named row.
    pub fn observation_repositories(&self, user_id: &str) -> Result<Vec<Repository>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE user_id=?1 AND deleted_at IS NULL ORDER BY updated_at DESC",
            )
            .map_err(db_error)?;
        let repositories = statement
            .query_map([user_id], repository_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(repositories)
    }

    pub fn managed_worktree_paths(&self) -> Result<Vec<ManagedWorktreePath>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT t.user_id,t.id,t.worktree_path,\
                        r.id,r.name,r.path,r.base_branch,r.origin,r.remote_url,r.color,r.avatar_url,r.created_at,r.updated_at, \
                        t.deleted_at,t.state \
                 FROM threads t \
                 JOIN repositories r ON r.id=t.repository_id AND r.user_id=t.user_id \
                 WHERE t.kind='repository' AND t.worktree_path<>'' \
                 ORDER BY t.worktree_path",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok(ManagedWorktreePath {
                    user_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    worktree_path: row.get(2)?,
                    repository: Repository {
                        id: row.get(3)?,
                        name: row.get(4)?,
                        path: row.get(5)?,
                        base_branch: row.get(6)?,
                        origin: row.get(7)?,
                        remote_url: row.get(8)?,
                        color: row.get(9)?,
                        avatar_url: row.get(10)?,
                        created_at: row.get(11)?,
                        updated_at: row.get(12)?,
                    },
                    retired: row.get::<_, Option<i64>>(13)?.is_some()
                        || row.get::<_, String>(14)? == "archived",
                })
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    pub fn repoint_managed_worktree(
        &self,
        user_id: &str,
        thread_id: &str,
        previous_path: &str,
        next_path: &str,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE threads SET worktree_path=?1,updated_at=?2 \
                 WHERE id=?3 AND user_id=?4 AND worktree_path=?5 AND kind='repository' AND deleted_at IS NULL",
                params![next_path, chrono::Utc::now().timestamp(), thread_id, user_id, previous_path],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("managed worktree changed during relocation".into());
        }
        transaction
            .execute(
                "UPDATE plan_worktree_bindings SET worktree_path=?1 WHERE user_id=?2 AND thread_id=?3 AND worktree_path=?4",
                params![next_path, user_id, thread_id, previous_path],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE plan_implementation_worktrees SET worktree_path=?1,updated_at=?2 \
                 WHERE user_id=?3 AND thread_id=?4 AND worktree_path=?5",
                params![
                    next_path,
                    chrono::Utc::now().timestamp(),
                    user_id,
                    thread_id,
                    previous_path
                ],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)
    }

    pub fn retire_managed_worktree_path(
        &self,
        user_id: &str,
        thread_id: &str,
        previous_path: &str,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE threads SET worktree_path='',updated_at=?1 \
                 WHERE id=?2 AND user_id=?3 AND worktree_path=?4 AND kind='repository' \
                   AND (deleted_at IS NOT NULL OR state='archived')",
                params![
                    chrono::Utc::now().timestamp(),
                    thread_id,
                    user_id,
                    previous_path
                ],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("retired worktree changed during cleanup".into());
        }
        transaction
            .execute(
                "DELETE FROM plan_worktree_bindings WHERE user_id=?1 AND thread_id=?2 AND worktree_path=?3",
                params![user_id, thread_id, previous_path],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "DELETE FROM plan_implementation_worktrees WHERE user_id=?1 AND thread_id=?2 AND worktree_path=?3",
                params![user_id, thread_id, previous_path],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)
    }
}
