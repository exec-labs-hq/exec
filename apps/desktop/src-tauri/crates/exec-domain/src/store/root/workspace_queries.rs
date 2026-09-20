use super::super::*;

impl Store {
    /// Every local repository root currently owned by a user.
    ///
    /// Paths are used to authorize filesystem operations, independently of
    /// whether a cloud plan is materialized in a worktree.
    pub fn registered_roots(&self, user_id: &str) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT path FROM repositories WHERE user_id=?1 AND deleted_at IS NULL \
                 UNION \
                 SELECT worktree_path FROM threads WHERE user_id=?1 AND kind='repository' AND deleted_at IS NULL AND state='active'",
            )
            .map_err(db_error)?;
        let roots = statement
            .query_map([user_id], |row| row.get(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(roots)
    }

    /// Resolve one owned execution scope for settings-time model discovery.
    ///
    /// A model catalog is vendor-owned and needs a real working directory for
    /// its short-lived probe. This chooses only an existing, owned, active
    /// thread and never accepts a renderer-supplied path or thread id.
    pub fn most_recent_execution_thread_id(&self, user_id: &str) -> Result<Option<String>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT id FROM threads
                 WHERE user_id=?1 AND deleted_at IS NULL AND state='active'
                   AND kind IN ('repository', 'task')
                 ORDER BY last_active DESC LIMIT 1",
                params![user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    pub fn repository_by_path(
        &self,
        user_id: &str,
        path: &str,
    ) -> Result<Option<Repository>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE path=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![path, user_id],
                repository_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// Return the default branch for one active, owned repository worktree.
    ///
    /// This repository lookup authorizes content observation. It is unrelated
    /// to the removed local plan-worktree binding state.
    pub fn repository_base_branch_for_worktree(
        &self,
        user_id: &str,
        worktree_path: &str,
    ) -> Result<Option<String>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT repository.base_branch FROM threads AS thread \
                 JOIN repositories AS repository \
                   ON repository.id=thread.repository_id AND repository.user_id=thread.user_id \
                 WHERE thread.user_id=?1 AND thread.worktree_path=?2 AND thread.kind='repository' \
                   AND thread.deleted_at IS NULL AND thread.state='active' \
                   AND repository.deleted_at IS NULL LIMIT 1",
                params![user_id, worktree_path],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    pub fn thread(&self, user_id: &str, thread_id: &str) -> Result<Option<Thread>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state,archive_commit,archived_at,kind \
                 FROM threads WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL AND state='active'",
                params![thread_id, user_id],
                thread_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// Every active repository worktree in one repository family.
    ///
    /// Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
    ///
    /// Agent sessions groups a repository and its linked worktrees, so it needs
    /// the whole family to decide which worktree a discovered session ran in
    /// and therefore which one a resume would modify.
    pub fn repository_threads(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Vec<Thread>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state,archive_commit,archived_at,kind \
                 FROM threads \
                 WHERE user_id=?1 AND repository_id=?2 AND kind='repository' \
                   AND deleted_at IS NULL AND state='active' \
                 ORDER BY last_active DESC \
                 LIMIT 512",
            )
            .map_err(db_error)?;
        let threads = statement
            .query_map(params![user_id, repository_id], thread_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(threads)
    }

    /// Resolve one active repository worktree owned by this user.
    ///
    /// All Projects resume is permitted only when the catalog already bound a
    /// row to this exact thread. The lookup intentionally does not accept a
    /// repository id or a path from the renderer as a substitute.
    pub fn active_repository_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Option<Thread>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT thread.id,thread.repository_id,thread.title,thread.branch,thread.worktree_path,thread.last_active,thread.pinned,thread.created_at,thread.updated_at,thread.state,thread.archive_commit,thread.archived_at,thread.kind \
                 FROM threads AS thread JOIN repositories AS repository ON repository.id=thread.repository_id \
                 WHERE thread.id=?1 AND thread.user_id=?2 AND thread.kind='repository' \
                   AND thread.deleted_at IS NULL AND thread.state='active' \
                   AND repository.user_id=?2 AND repository.deleted_at IS NULL LIMIT 1",
                params![thread_id, user_id],
                thread_from_row,
            )
            .optional()
            .map_err(db_error)
    }
}
