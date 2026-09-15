use super::*;

impl Store {
    /// Every workspace this account has Loops in.
    ///
    /// Needed because reconciling an inbox is per workspace, and the answer
    /// "nothing is open here" is only correct if it is actually given: a
    /// workspace that is never reconciled keeps its last alert forever.
    pub fn loop_organizations(&self, user_id: &str) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare("SELECT DISTINCT organization_id FROM loops WHERE user_id = ?1 LIMIT 100")
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id], |row| row.get::<_, String>(0))
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Every Loop condition currently open for this account, in every
    /// workspace.
    ///
    /// The condition source for the inbox: a Run that is blocked, failed, or
    /// out of time, whose Loop still exists and which nobody has acknowledged.
    /// Deliberately unfiltered by workspace, because background work crosses
    /// organizations and a Run does not stop needing a person when its owner
    /// switches workspace.
    ///
    /// Because this states what is open *now*, retrying a Run, acknowledging
    /// it, or deleting its Loop closes its notification without any of them
    /// having to remember to.
    pub fn open_loop_conditions(&self, user_id: &str) -> Result<Vec<OpenLoopCondition>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT r.organization_id, r.id, r.loop_id, r.repository_id, r.snapshot_name, \
                        r.status, r.reason_code, \
                        COALESCE(r.terminal_at_ms, r.updated_at_ms) \
                 FROM loop_runs r \
                 JOIN loops l ON l.id = r.loop_id AND l.deleted_at_ms IS NULL \
                 WHERE r.user_id = ?1 \
                   AND r.status IN ('blocked', 'failed', 'time_limit_exceeded') \
                   AND r.attention_ack_at_ms IS NULL \
                 ORDER BY r.updated_at_ms DESC, r.id DESC LIMIT 200",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id], |row| {
                Ok(OpenLoopCondition {
                    organization_id: row.get(0)?,
                    run_id: row.get(1)?,
                    loop_id: row.get(2)?,
                    project_id: row.get(3)?,
                    loop_name: row.get(4)?,
                    status: RunStatus::parse(&row.get::<_, String>(5)?)
                        .unwrap_or(RunStatus::Blocked),
                    reason_code: row.get(6)?,
                    occurred_at_ms: row.get(7)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    pub fn acknowledge_loop_attention(
        &self,
        user_id: &str,
        run_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        connection
            .execute(
                "UPDATE loop_runs SET attention_ack_at_ms = ?3 \
                 WHERE id = ?1 AND user_id = ?2 AND attention_ack_at_ms IS NULL \
                   AND status IN ('blocked', 'failed', 'time_limit_exceeded')",
                params![run_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
