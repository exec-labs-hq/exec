use super::super::*;

impl Store {
    // Example: T4 registers `/Users/me/code/exec`, then persists that absolute
    // path here. The path is machine-local; sync copies only portable metadata.
    pub fn insert_repository(&self, user_id: &str, repository: &Repository) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO repositories( \
                   id,user_id,name,remote_url,origin,color,avatar_url,created_at,updated_at,path,base_branch \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                params![
                    repository.id,
                    user_id,
                    repository.name,
                    repository.remote_url,
                    repository.origin,
                    repository.color,
                    repository.avatar_url,
                    repository.created_at,
                    repository.updated_at,
                    repository.path,
                    repository.base_branch
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn insert_thread(&self, user_id: &str, thread: &Thread) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO threads( \
                   id,repository_id,user_id,title,pinned,last_active,created_at,updated_at,branch,worktree_path,state,archive_commit,archived_at,kind \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
                params![
                    thread.id,
                    thread.repository_id,
                    user_id,
                    thread.title,
                    thread.pinned,
                    thread.last_active,
                    thread.created_at,
                    thread.updated_at,
                    thread.branch,
                    thread.worktree_path,
                    thread.state,
                    thread.archive_commit,
                    thread.archived_at,
                    thread.kind.as_str(),
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Record a Thread whose row may already exist, re-pointing it at the
    /// workspace that exists now.
    ///
    /// A Loop Run's Thread id is derived from the Run id, so a retry after an
    /// interrupted attempt addresses the same row. If the worktree it named was
    /// deleted and rebuilt, the row has to follow it: leaving the old branch and
    /// path in place would point a person at a directory that is not there.
    pub fn upsert_thread(&self, user_id: &str, thread: &Thread) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE threads SET repository_id = ?2, title = ?3, last_active = ?4, \
                   updated_at = ?5, branch = ?6, worktree_path = ?7, state = ?8, \
                   archive_commit = NULL, archived_at = NULL, deleted_at = NULL, kind = ?9 \
                 WHERE id = ?1 AND user_id = ?10",
                params![
                    thread.id,
                    thread.repository_id,
                    thread.title,
                    thread.last_active,
                    thread.updated_at,
                    thread.branch,
                    thread.worktree_path,
                    thread.state,
                    thread.kind.as_str(),
                    user_id,
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
