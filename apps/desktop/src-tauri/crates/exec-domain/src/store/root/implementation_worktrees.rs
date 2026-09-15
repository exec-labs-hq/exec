use super::super::*;

impl Store {
    pub fn plan_implementation_worktree(
        &self,
        user_id: &str,
        plan_id: &str,
    ) -> Result<Option<PlanImplementationWorktree>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT implementation.plan_id,implementation.thread_id,implementation.worktree_path,\
                        implementation.confirmed_plan_revision_id,implementation.created_at,implementation.updated_at \
                 FROM plan_implementation_worktrees AS implementation \
                 JOIN threads AS thread ON thread.id=implementation.thread_id AND thread.user_id=implementation.user_id \
                 WHERE implementation.user_id=?1 AND implementation.plan_id=?2 \
                   AND thread.kind='repository' AND thread.deleted_at IS NULL AND thread.state='active'",
                params![user_id, plan_id],
                |row| {
                    Ok(PlanImplementationWorktree {
                        plan_id: row.get(0)?,
                        thread_id: row.get(1)?,
                        worktree_path: row.get(2)?,
                        confirmed_plan_revision_id: row.get(3)?,
                        created_at: row.get(4)?,
                        updated_at: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// Claim a newly created repository thread as a plan's one visible
    /// implementation workspace.
    ///
    /// The reader and writer share the exact same usability rule: a claim is
    /// reusable only when its repository thread is active and owned by this
    /// user. An archived, deleted, or archiving thread is not reusable, so the
    /// new active worktree replaces that stale claim atomically.
    pub fn claim_plan_implementation_worktree(
        &self,
        user_id: &str,
        plan_id: &str,
        thread_id: &str,
        confirmed_plan_revision_id: &str,
    ) -> Result<PlanImplementationWorktree, PlanImplementationWorktreeClaimError> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        let transaction = connection
            .transaction()
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        let thread_worktree: Option<String> = transaction
            .query_row(
                "SELECT worktree_path FROM threads WHERE id=?1 AND user_id=?2 \
                 AND kind='repository' AND deleted_at IS NULL AND state='active'",
                params![thread_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        let Some(worktree_path) = thread_worktree else {
            return Err(PlanImplementationWorktreeClaimError::ThreadUnavailable);
        };
        let existing = transaction
            .query_row(
                "SELECT implementation.thread_id,implementation.created_at, \
                        EXISTS( \
                          SELECT 1 FROM threads AS thread \
                          WHERE thread.id=implementation.thread_id \
                            AND thread.user_id=implementation.user_id \
                            AND thread.kind='repository' \
                            AND thread.deleted_at IS NULL \
                            AND thread.state='active' \
                        ) \
                 FROM plan_implementation_worktrees AS implementation \
                 WHERE implementation.user_id=?1 AND implementation.plan_id=?2",
                params![user_id, plan_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, bool>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        if let Some((existing_thread_id, created_at, existing_is_active)) = existing {
            if existing_is_active && existing_thread_id != thread_id {
                return Err(PlanImplementationWorktreeClaimError::Conflict);
            }
            if existing_is_active {
                transaction
                    .execute(
                        "UPDATE plan_implementation_worktrees \
                         SET worktree_path=?1,confirmed_plan_revision_id=?2,updated_at=?3 \
                         WHERE user_id=?4 AND plan_id=?5",
                        params![
                            worktree_path,
                            confirmed_plan_revision_id,
                            now,
                            user_id,
                            plan_id
                        ],
                    )
                    .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
            } else {
                transaction
                    .execute(
                        "UPDATE plan_implementation_worktrees \
                         SET thread_id=?1,worktree_path=?2,confirmed_plan_revision_id=?3, \
                             created_at=?4,updated_at=?4 \
                         WHERE user_id=?5 AND plan_id=?6",
                        params![
                            thread_id,
                            worktree_path,
                            confirmed_plan_revision_id,
                            now,
                            user_id,
                            plan_id,
                        ],
                    )
                    .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
            }
            transaction
                .commit()
                .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
            return Ok(PlanImplementationWorktree {
                plan_id: plan_id.to_string(),
                thread_id: thread_id.to_string(),
                worktree_path: worktree_path.to_string(),
                confirmed_plan_revision_id: confirmed_plan_revision_id.to_string(),
                created_at: if existing_is_active { created_at } else { now },
                updated_at: now,
            });
        }
        transaction
            .execute(
                "INSERT INTO plan_implementation_worktrees(\
                   user_id,plan_id,thread_id,worktree_path,confirmed_plan_revision_id,created_at,updated_at\
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![user_id, plan_id, thread_id, worktree_path, confirmed_plan_revision_id, now, now],
            )
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        transaction
            .commit()
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        Ok(PlanImplementationWorktree {
            plan_id: plan_id.to_string(),
            thread_id: thread_id.to_string(),
            worktree_path: worktree_path.to_string(),
            confirmed_plan_revision_id: confirmed_plan_revision_id.to_string(),
            created_at: now,
            updated_at: now,
        })
    }

    /// Drop a claim only when its thread cannot satisfy the same active-thread
    /// predicate used by lookup and claim. This gives interrupted archives a
    /// bounded recovery path without letting a renderer detach a live workspace.
    pub fn release_unusable_plan_implementation_worktree(
        &self,
        user_id: &str,
        plan_id: &str,
    ) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "DELETE FROM plan_implementation_worktrees AS implementation \
                 WHERE implementation.user_id=?1 AND implementation.plan_id=?2 \
                   AND NOT EXISTS( \
                     SELECT 1 FROM threads AS thread \
                     WHERE thread.id=implementation.thread_id \
                       AND thread.user_id=implementation.user_id \
                       AND thread.kind='repository' \
                       AND thread.deleted_at IS NULL \
                       AND thread.state='active' \
                   )",
                params![user_id, plan_id],
            )
            .map_err(db_error)?;
        Ok(changed > 0)
    }

    /// Return the persisted default branch for one active repository worktree.
    /// The worktree path is scoped to the current user so renderer input cannot
    /// use another account's repository metadata.
    pub fn repository_base_branch_for_worktree(
        &self,
        user_id: &str,
        worktree_path: &str,
    ) -> Result<Option<String>, String> {
        let connection = self.lock_connection()?;
        connection
            .query_row(
                "SELECT r.base_branch FROM threads t \
                 JOIN repositories r ON r.id=t.repository_id AND r.user_id=t.user_id \
                 WHERE t.user_id=?1 AND t.worktree_path=?2 AND t.kind='repository' \
                   AND t.deleted_at IS NULL AND t.state='active' AND r.deleted_at IS NULL \
                 LIMIT 1",
                params![user_id, worktree_path],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }
}
