use super::*;

impl Store {
    /// Claim the Loop's workspace for this Run, before the Git work that
    /// creates or reuses it.
    ///
    /// The row exists first so a crash leaves evidence of what was being built
    /// rather than an anonymous directory nobody can attribute.
    ///
    /// The identity comes back out rather than in, because the first Run of a
    /// Loop invents it and every later Run has to inherit it. A Run that
    /// allocated its own directory name would silently start a second workspace
    /// for the same Loop - which is the whole cost this ownership removes.
    pub fn reserve_loop_workspace(
        &self,
        loop_id: &str,
        run_id: &str,
        proposed_thread_id: &str,
        proposed_branch: &str,
        fence: i64,
        now_ms: i64,
    ) -> Result<WorkspaceIdentity, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO loop_workspaces(loop_id, thread_id, branch_name, state, \
                   last_run_id, claim_fence, created_at_ms, updated_at_ms) \
                 VALUES(?1, ?2, ?3, 'reserved', ?4, ?5, ?6, ?6) \
                 ON CONFLICT(loop_id) DO UPDATE SET last_run_id = ?4, claim_fence = ?5, \
                   updated_at_ms = ?6",
                params![
                    loop_id,
                    proposed_thread_id,
                    proposed_branch,
                    run_id,
                    fence,
                    now_ms
                ],
            )
            .map_err(db_error)?;
        let identity = transaction
            .query_row(
                "SELECT thread_id, branch_name FROM loop_workspaces WHERE loop_id = ?1",
                params![loop_id],
                |row| {
                    Ok(WorkspaceIdentity {
                        thread_id: row.get(0)?,
                        branch_name: row.get(1)?,
                    })
                },
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(identity)
    }
}
