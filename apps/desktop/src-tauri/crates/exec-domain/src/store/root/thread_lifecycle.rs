use super::super::*;

impl Store {
    pub fn mark_thread_archiving(&self, user_id: &str, thread_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let changed = self.lock_connection()?
            .execute(
                "UPDATE threads SET state='archiving',updated_at=?1 WHERE id=?2 AND user_id=?3 AND kind='repository' AND deleted_at IS NULL AND state='active'",
                params![now, thread_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown active thread".into());
        }
        Ok(())
    }

    pub fn restore_thread_active(&self, user_id: &str, thread_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let changed = self.lock_connection()?
            .execute(
                "UPDATE threads SET state='active',archive_commit=NULL,updated_at=?1 \
                 WHERE id=?2 AND user_id=?3 AND kind='repository' AND deleted_at IS NULL AND state='archiving'",
                params![now, thread_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown archiving thread".into());
        }
        Ok(())
    }

    /// Record the stable archive point before the worktree folder disappears.
    /// Startup recovery uses this checkpoint to distinguish a removable
    /// workspace from an archive that had not reached its durable boundary.
    pub fn checkpoint_thread_archive_commit(
        &self,
        user_id: &str,
        thread_id: &str,
        archive_commit: &str,
    ) -> Result<(), String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE threads SET archive_commit=?1,updated_at=?2 \
                 WHERE id=?3 AND user_id=?4 AND kind='repository' AND deleted_at IS NULL \
                   AND state='archiving'",
                params![
                    archive_commit,
                    chrono::Utc::now().timestamp(),
                    thread_id,
                    user_id
                ],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown archiving thread".into());
        }
        Ok(())
    }

    /// Converge only interrupted archive operations. A recorded archive commit
    /// plus a missing worktree means Git removal already succeeded; otherwise
    /// the worktree remains usable and admission must be reopened.
    pub fn recover_interrupted_archives(&self) -> Result<(), String> {
        let rows = {
            let connection = self.lock_connection()?;
            let mut statement = connection
                .prepare(
                    "SELECT id,user_id,worktree_path,archive_commit FROM threads \
                     WHERE kind='repository' AND state='archiving' AND deleted_at IS NULL",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                    ))
                })
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            rows
        };

        for (thread_id, user_id, worktree_path, archive_commit) in rows {
            if let Some(archive_commit) = archive_commit.filter(|commit| !commit.is_empty()) {
                if !std::path::Path::new(&worktree_path).exists() {
                    self.finish_thread_archive(
                        &user_id,
                        &thread_id,
                        &archive_commit,
                        chrono::Utc::now().timestamp(),
                    )?;
                    continue;
                }
            }
            self.restore_thread_active(&user_id, &thread_id)?;
        }
        Ok(())
    }

    pub fn finish_thread_archive(
        &self,
        user_id: &str,
        thread_id: &str,
        archive_commit: &str,
        archived_at: i64,
    ) -> Result<(), String> {
        self.finish_thread_archive_with_commit(
            user_id,
            thread_id,
            Some(archive_commit),
            archived_at,
        )
    }

    /// Preserve an orphaned workspace's history without claiming a Git snapshot.
    /// The archive workflow proves its folder absent while holding admission.
    pub(crate) fn finish_missing_thread_archive(
        &self,
        user_id: &str,
        thread_id: &str,
        archived_at: i64,
    ) -> Result<(), String> {
        self.finish_thread_archive_with_commit(user_id, thread_id, None, archived_at)
    }

    fn finish_thread_archive_with_commit(
        &self,
        user_id: &str,
        thread_id: &str,
        archive_commit: Option<&str>,
        archived_at: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE threads SET state='archived',archive_commit=?1,archived_at=?2,updated_at=?2 WHERE id=?3 AND user_id=?4 AND kind='repository' AND deleted_at IS NULL AND state='archiving'",
                params![archive_commit, archived_at, thread_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown archiving thread".into());
        }
        crate::store::loops::achieved_archive::complete_workspace_archive(
            &transaction,
            user_id,
            thread_id,
            archived_at.saturating_mul(1000),
        )?;
        transaction.commit().map_err(db_error)
    }
}
