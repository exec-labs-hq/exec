use super::*;

impl Store {
    /// Which of these Run ids still exist.
    ///
    /// Used to decide whether a report pin has anything behind it. The rows are
    /// the authority, so this answers about rows and the caller treats an
    /// unanswerable question as "keep it".
    pub fn existing_loop_runs(
        &self,
        user_id: &str,
        run_ids: &[String],
    ) -> Result<std::collections::HashSet<String>, String> {
        if run_ids.is_empty() {
            return Ok(std::collections::HashSet::new());
        }
        let connection = self.lock_connection()?;
        let placeholders = vec!["?"; run_ids.len()].join(",");
        let mut statement = connection
            .prepare(&format!(
                "SELECT id FROM loop_runs WHERE user_id = ?1 AND id IN ({placeholders})"
            ))
            .map_err(db_error)?;
        let mut values: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(run_ids.len() + 1);
        values.push(&user_id);
        for id in run_ids {
            values.push(id);
        }
        let rows = statement
            .query_map(values.as_slice(), |row| row.get::<_, String>(0))
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<std::collections::HashSet<_>>>()
            .map_err(db_error)
    }

    /// Reservations that were never followed by a worktree.
    ///
    /// The row is written before Git runs, so a preparation that fails in
    /// between leaves a record pointing at a directory that was never created.
    /// Nothing on disk is at stake and nothing can be recovered from it, so
    /// this is not retention: it is a record that was never true. The caller
    /// still confirms the path is absent before forgetting it, because a
    /// `reserved` row is also what a workspace looks like a few milliseconds
    /// before it becomes real.
    pub fn unbacked_loop_reservations(
        &self,
        user_id: &str,
        settled_before_ms: i64,
    ) -> Result<Vec<ReclaimableWorkspace>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT w.loop_id, w.last_run_id, w.thread_id, t.worktree_path, p.path, \
                        w.branch_name, NULL \
                 FROM loop_workspaces w \
                 JOIN loop_runs r ON r.id = w.last_run_id \
                 JOIN threads t ON t.id = w.thread_id AND t.deleted_at IS NULL \
                 JOIN repositories p ON p.id = r.repository_id AND p.deleted_at IS NULL \
                 WHERE r.user_id = ?1 AND w.state = 'reserved' \
                   AND r.status IN ('failed', 'time_limit_exceeded', 'stopped', 'blocked') \
                   AND w.updated_at_ms <= ?2 \
                 ORDER BY w.updated_at_ms ASC LIMIT 50",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, settled_before_ms], |row| {
                Ok(ReclaimableWorkspace {
                    loop_id: row.get(0)?,
                    run_id: row.get(1)?,
                    thread_id: row.get(2)?,
                    worktree_path: row.get(3)?,
                    repository_path: row.get(4)?,
                    branch_name: row.get(5)?,
                    report_commit_sha: row.get(6)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Workspaces whose disk can be given back.
    ///
    /// Selection is the whole retention policy, expressed once in SQL so the
    /// reaper cannot apply a different rule than the one written down: a Loop
    /// whose last Run has stopped changing on its own, a workspace that was
    /// actually provisioned, and either a deleted Loop, an age past the
    /// retention window, or a Project that already keeps enough newer ones.
    /// Whether it is *safe* to remove - uncommitted work, an uncommitted
    /// report - is a filesystem question and stays with the caller, which is
    /// why this returns candidates rather than orders.
    ///
    /// `blocked` is included, but only on age. A blocked Run is waiting for a
    /// person and its workspace is the evidence they will want, so it is never
    /// evicted merely because newer Runs exist. After the retention window a
    /// person has had a fortnight of prompts about it, and the report is in Git
    /// either way.
    ///
    /// Crossing organizations on purpose: reclaiming disk is not a thing the
    /// current selection should change.
    pub fn reclaimable_loop_workspaces(
        &self,
        user_id: &str,
        retention_ms: i64,
        keep_per_project: i64,
        now_ms: i64,
    ) -> Result<Vec<ReclaimableWorkspace>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "WITH finished AS ( \
                   SELECT w.loop_id AS loop_id, w.last_run_id AS run_id, \
                          w.thread_id AS thread_id, \
                          t.worktree_path AS worktree_path, p.path AS repository_path, \
                          rep.commit_sha AS commit_sha, r.status AS status, \
                          w.branch_name AS branch_name, \
                          (l.deleted_at_ms IS NOT NULL) AS abandoned, \
                          COALESCE(r.terminal_at_ms, r.updated_at_ms) AS finished_at_ms, \
                          ROW_NUMBER() OVER ( \
                            PARTITION BY r.repository_id \
                            ORDER BY COALESCE(r.terminal_at_ms, r.updated_at_ms) DESC, \
                                     r.id DESC) AS recency \
                   FROM loop_workspaces w \
                   JOIN loop_runs r ON r.id = w.last_run_id \
                   JOIN loops l ON l.id = w.loop_id \
                   JOIN threads t ON t.id = w.thread_id AND t.deleted_at IS NULL \
                   JOIN repositories p ON p.id = r.repository_id AND p.deleted_at IS NULL \
                   LEFT JOIN loop_run_reports rep ON rep.run_id = r.id \
                   WHERE r.user_id = ?1 AND w.state = 'provisioned' \
                     AND r.status IN ('failed', 'time_limit_exceeded', 'stopped', 'blocked') \
                 ) \
                 SELECT loop_id, run_id, thread_id, worktree_path, repository_path, \
                        branch_name, commit_sha \
                 FROM finished \
                 WHERE abandoned \
                    OR finished_at_ms <= ?2 \
                    OR (recency > ?3 AND status NOT IN ('blocked')) \
                 ORDER BY finished_at_ms ASC LIMIT 50",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![user_id, now_ms - retention_ms, keep_per_project.max(1)],
                |row| {
                    Ok(ReclaimableWorkspace {
                        loop_id: row.get(0)?,
                        run_id: row.get(1)?,
                        thread_id: row.get(2)?,
                        worktree_path: row.get(3)?,
                        repository_path: row.get(4)?,
                        branch_name: row.get(5)?,
                        report_commit_sha: row.get(6)?,
                    })
                },
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Record that Exec was doing background work at this moment, and return
    /// the moment it last was.
    ///
    /// One row, one write per pass. The previous value is what makes downtime
    /// answerable: a schedule cannot fire while Exec is not running, and this is
    /// the only durable evidence of when that was true. A monotonic clock
    /// cannot substitute - it starts again with every process and knows nothing
    /// about the hours before it.
    pub fn observe_loop_availability(
        &self,
        user_id: &str,
        now_ms: i64,
    ) -> Result<Option<i64>, String> {
        let connection = self.lock_connection()?;
        let previous: Option<i64> = connection
            .query_row(
                "SELECT observed_at_ms FROM loop_availability WHERE user_id = ?1",
                params![user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        connection
            .execute(
                "INSERT INTO loop_availability(user_id, observed_at_ms) VALUES(?1, ?2) \
                 ON CONFLICT(user_id) DO UPDATE SET observed_at_ms = ?2 \
                 WHERE observed_at_ms < ?2",
                params![user_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(previous)
    }

    /// Forget a workspace that is no longer on disk.
    ///
    /// The Thread row is the owner of the directory, so it is marked deleted in
    /// the same transaction as the workspace row is removed: a Thread pointing
    /// at a directory that no longer exists is an entry in somebody's Project
    /// tree that opens nothing.
    pub fn forget_loop_workspace(
        &self,
        user_id: &str,
        loop_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let thread_id: Option<String> = transaction
            .query_row(
                "SELECT w.thread_id FROM loop_workspaces w \
                 JOIN loops l ON l.id = w.loop_id \
                 WHERE w.loop_id = ?1 AND l.user_id = ?2",
                params![loop_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let Some(thread_id) = thread_id else {
            transaction.commit().map_err(db_error)?;
            return Ok(());
        };
        transaction
            .execute(
                "UPDATE threads SET deleted_at = ?3, updated_at = ?3 \
                 WHERE id = ?1 AND user_id = ?2",
                params![thread_id, user_id, now_ms / 1000],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "DELETE FROM loop_workspaces WHERE loop_id = ?1",
                params![loop_id],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(())
    }
}
