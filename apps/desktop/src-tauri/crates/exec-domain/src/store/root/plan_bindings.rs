use super::super::*;

impl Store {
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

    pub fn plan_worktree_binding(
        &self,
        user_id: &str,
        plan_id: &str,
    ) -> Result<Option<PlanWorktreeBinding>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT plan_id,thread_id,worktree_path,created_at FROM plan_worktree_bindings \
                 WHERE user_id=?1 AND plan_id=?2",
                params![user_id, plan_id],
                |row| {
                    Ok(PlanWorktreeBinding {
                        plan_id: row.get(0)?,
                        thread_id: row.get(1)?,
                        worktree_path: row.get(2)?,
                        created_at: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    pub fn bind_plan_worktree(
        &self,
        user_id: &str,
        plan_id: &str,
        thread_id: &str,
        worktree_path: &str,
    ) -> Result<PlanWorktreeBinding, String> {
        // Resolve the thread's stored worktree path under a short-lived lock,
        // then release it before validating the caller's path. Canonicalization
        // performs blocking filesystem IO (stat + readlink), which must never
        // run while the global connection mutex is held.
        let stored_worktree: Option<String> = {
            let connection = self.lock_connection()?;
            connection
                .query_row(
                    "SELECT worktree_path FROM threads \
                     WHERE id=?1 AND user_id=?2 AND kind='repository' \
                       AND deleted_at IS NULL AND state='active'",
                    params![thread_id, user_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_error)?
        };
        let Some(stored_worktree) = stored_worktree else {
            return Err("unknown active repository thread".into());
        };
        // Match the caller's path against the thread's stored path off the lock.
        // A worktree may be referenced through a symlinked prefix (for example
        // the macOS `/tmp -> /private/tmp` alias), so both sides are compared
        // canonically when a verbatim comparison fails.
        if !worktree_paths_match(&stored_worktree, worktree_path) {
            return Err("unknown active repository thread".into());
        }

        let now = chrono::Utc::now().timestamp();
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        // Re-read the snapshot inside the write transaction. If the thread was
        // relocated, archived, or deleted between the unlocked validation and
        // now, refuse rather than persist a stale binding. This is a pure string
        // comparison with no filesystem IO, so it is safe under the lock.
        let current_worktree: Option<String> = transaction
            .query_row(
                "SELECT worktree_path FROM threads \
                 WHERE id=?1 AND user_id=?2 AND kind='repository' \
                   AND deleted_at IS NULL AND state='active'",
                params![thread_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if current_worktree.as_deref() != Some(stored_worktree.as_str()) {
            return Err("managed worktree changed during plan binding".into());
        }

        // A worktree hosts exactly one plan. The unique constraints on
        // (user_id, thread_id) and (user_id, worktree_path) make the
        // relationship one-to-one, so creating a plan in a worktree that already
        // has one deliberately evicts the prior binding. We clear any row that
        // collides on this plan, thread, or path before inserting the
        // replacement. The binding table is the single source of truth for which
        // plan owns a worktree; a caller holding an editor for an evicted plan
        // must reconcile against list_plan_worktree_bindings.
        transaction
            .execute(
                "DELETE FROM plan_worktree_bindings \
                 WHERE user_id=?1 AND (plan_id=?2 OR thread_id=?3 OR worktree_path=?4)",
                params![user_id, plan_id, thread_id, worktree_path],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO plan_worktree_bindings(user_id,plan_id,thread_id,worktree_path,created_at) \
                 VALUES(?1,?2,?3,?4,?5)",
                params![user_id, plan_id, thread_id, worktree_path, now],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(PlanWorktreeBinding {
            plan_id: plan_id.to_string(),
            thread_id: thread_id.to_string(),
            worktree_path: worktree_path.to_string(),
            created_at: now,
        })
    }

    pub fn list_plan_worktree_bindings(
        &self,
        user_id: &str,
    ) -> Result<Vec<PlanWorktreeBinding>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT plan_id,thread_id,worktree_path,created_at FROM plan_worktree_bindings \
                 WHERE user_id=?1 ORDER BY created_at DESC",
            )
            .map_err(db_error)?;
        let bindings = statement
            .query_map([user_id], |row| {
                Ok(PlanWorktreeBinding {
                    plan_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    worktree_path: row.get(2)?,
                    created_at: row.get(3)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(bindings)
    }
}
