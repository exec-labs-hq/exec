use super::*;

impl Store {
    /// Run-backed workspaces a person can actually enter, for the Project tree.
    ///
    /// Bounded on purpose: every Run that is still going, plus the three most
    /// recent finished ones per Project. A Loop that has run nightly for a year
    /// must not put 365 leaves in somebody's sidebar, and a Run with no
    /// provisioned workspace must not appear as a workspace that cannot be
    /// opened. Loops and full history live on the Loops pages, which is where a
    /// person goes to look for them.
    pub fn list_loop_workspaces(
        &self,
        user_id: &str,
        organization_id: &str,
    ) -> Result<Vec<LoopWorkspaceEntry>, String> {
        let connection = self.lock_connection()?;
        // The ranking is the database's job. Loading every workspace this
        // account ever provisioned and keeping three of them in Rust means a
        // year of nightly Runs is read, allocated, and discarded on every
        // sidebar refresh.
        let mut statement = connection
            .prepare(
                "WITH visible AS ( \
                   SELECT w.thread_id AS thread_id, r.id AS run_id, r.loop_id AS loop_id, \
                          r.repository_id AS project_id, r.snapshot_name AS loop_name, \
                          r.status AS status, r.updated_at_ms AS updated_at_ms, \
                          (r.status IN ('failed', 'time_limit_exceeded', 'stopped')) AS finished \
                   FROM loop_workspaces w \
                   JOIN loop_runs r ON r.id = w.last_run_id \
                   JOIN threads t ON t.id = w.thread_id AND t.deleted_at IS NULL \
                   WHERE r.user_id = ?1 AND r.organization_id = ?2 AND w.state = 'provisioned' \
                 ), ranked AS ( \
                   SELECT visible.*, \
                          ROW_NUMBER() OVER ( \
                            PARTITION BY project_id, finished \
                            ORDER BY updated_at_ms DESC, run_id DESC) AS rank \
                   FROM visible \
                 ) \
                 SELECT thread_id, run_id, loop_id, project_id, loop_name, status \
                 FROM ranked WHERE finished = 0 OR rank <= ?3 \
                 ORDER BY project_id, updated_at_ms DESC, run_id DESC",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![
                    user_id,
                    organization_id,
                    TERMINAL_WORKSPACES_PER_PROJECT as i64
                ],
                |row| {
                    let status: String = row.get(5)?;
                    Ok(LoopWorkspaceEntry {
                        thread_id: row.get(0)?,
                        run_id: row.get(1)?,
                        loop_id: row.get(2)?,
                        project_id: row.get(3)?,
                        loop_name: row.get(4)?,
                        status: RunStatus::parse(&status).unwrap_or(RunStatus::Stopped),
                    })
                },
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Which workspace a Loop belongs to, for the scope guard.
    ///
    /// `None` covers every reason equally - not this person's, deleted, never
    /// existed - so a command cannot be used to find out what exists elsewhere.
    pub fn loop_organization(
        &self,
        user_id: &str,
        loop_id: &str,
    ) -> Result<Option<String>, String> {
        let connection = self.lock_connection()?;
        connection
            .query_row(
                "SELECT organization_id FROM loops \
                 WHERE id = ?1 AND user_id = ?2 AND deleted_at_ms IS NULL",
                params![loop_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    /// Which workspace a Run belongs to, for the scope guard.
    pub fn run_organization(&self, user_id: &str, run_id: &str) -> Result<Option<String>, String> {
        let connection = self.lock_connection()?;
        connection
            .query_row(
                "SELECT r.organization_id FROM loop_runs r \
                 JOIN loops l ON l.id = r.loop_id \
                 WHERE r.id = ?1 AND r.user_id = ?2",
                params![run_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    /// How much work is waiting, how much is executing, and how long the oldest
    /// has been waiting.
    ///
    /// Waiting and executing are reported separately because they mean opposite
    /// things about health: work executing is Exec doing its job, and work
    /// waiting behind a Project already at its limit is correct behaviour, not
    /// a fault. Only waiting that nothing explains is a problem, which is why
    /// `projects_at_capacity` is here to explain it.
    pub fn loop_queue_depths(&self, user_id: &str, now_ms: i64) -> Result<QueueDepths, String> {
        let connection = self.lock_connection()?;
        let waiting = host_waiting(&connection, user_id)?;
        let executing = host_executing(&connection, user_id, now_ms)?;
        let projects_at_capacity: i64 = connection
            .query_row(
                &format!(
                    "SELECT COUNT(*) FROM ( \
                       SELECT repository_id FROM loop_runs outer_runs \
                       WHERE user_id = ?2 AND {WAITING_PREDICATE} \
                       GROUP BY repository_id \
                       HAVING (SELECT COUNT(*) FROM loop_runs \
                               WHERE loop_runs.repository_id = outer_runs.repository_id \
                                 AND {EXECUTING_PREDICATE}) >= ?3)"
                ),
                params![now_ms, user_id, PROJECT_EXECUTION_LIMIT],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let oldest_waiting_at_ms: Option<i64> = connection
            .query_row(
                &format!(
                    "SELECT MIN(created_at_ms) FROM loop_runs \
                     WHERE user_id = ?1 AND {WAITING_PREDICATE}"
                ),
                params![user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .flatten();
        let outbox: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM loop_sync_outbox \
                 WHERE user_id = ?1 AND state IN ('pending', 'claimed')",
                params![user_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        Ok(QueueDepths {
            waiting,
            executing,
            projects_at_capacity,
            oldest_waiting_at_ms,
            outbox,
        })
    }
}
