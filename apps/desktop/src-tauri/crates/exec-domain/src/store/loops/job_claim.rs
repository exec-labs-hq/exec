use super::*;

impl Store {
    // -- queue ---------------------------------------------------------------

    /// Claim one job, or return nothing.
    ///
    /// Selection prefers the Project with the fewest Runs already preparing, then
    /// the oldest job. That is load balancing rather than a fairness cursor: it
    /// needs no extra table, cannot go stale, and answers the question that
    /// actually matters, which is who is currently being served.
    pub fn claim_loop_job(
        &self,
        user_id: &str,
        worker_id: &str,
        now_ms: i64,
    ) -> Result<Option<ClaimedJob>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        // This is the dispatcher, and it is the only place execution capacity
        // is decided. Nothing above it refuses work; this decides when work
        // starts.
        //
        // The host limit is checked first because no Project has a slot when
        // the Mac has none.
        if host_executing(&transaction, user_id, now_ms)? >= HOST_EXECUTION_LIMIT {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        }
        // The per-Project limit is part of the candidate query rather than a
        // check on the winner. Checking afterwards is head-of-line blocking:
        // one saturated Project owning the oldest waiting Run would stop every
        // other Project's Loops from starting. Here a full Project is simply
        // not a candidate, and the next Project's Run is picked instead.
        //
        // Ordering is fairness first, then arrival: fewest Runs already
        // executing for that Project, then the Run that has waited longest.
        let candidate: Option<(String, i64, i64)> = transaction
            .query_row(
                &format!(
                    "SELECT j.run_id, j.fence, j.attempt \
                     FROM loop_run_jobs j \
                     JOIN loop_runs r ON r.id = j.run_id \
                     JOIN loops l ON l.id = r.loop_id \
                     JOIN repositories p ON p.id = r.repository_id \
                     WHERE j.state = 'queued' AND j.not_before_ms <= ?1 AND r.user_id = ?2 \
                       AND r.status = 'queued' AND l.state = 'enabled' \
                       AND l.deleted_at_ms IS NULL AND p.deleted_at IS NULL \
                       AND (SELECT COUNT(*) FROM loop_runs busy \
                            WHERE busy.repository_id = r.repository_id \
                              AND {EXECUTING_PREDICATE}) < ?3 \
                     ORDER BY (SELECT COUNT(*) FROM loop_runs busy \
                               WHERE busy.repository_id = r.repository_id \
                                 AND {EXECUTING_PREDICATE}), \
                              r.created_at_ms, r.id \
                     LIMIT 1"
                ),
                params![now_ms, user_id, PROJECT_EXECUTION_LIMIT],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((run_id, fence, attempt)) = candidate else {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        };
        let fence = fence + 1;
        transaction
            .execute(
                "UPDATE loop_run_jobs SET state = 'claimed', claimed_by = ?2, \
                   lease_until_ms = ?3, fence = ?4, attempt = attempt + 1, updated_at_ms = ?5 \
                 WHERE run_id = ?1 AND state = 'queued'",
                params![run_id, worker_id, now_ms + LEASE_MS, fence, now_ms],
            )
            .map_err(db_error)?;
        // Capacity is reserved here, before any filesystem work begins, so two
        // workers cannot both discover room for the last slot.
        transaction
            .execute(
                "UPDATE loop_runs SET status = 'preparing', version = version + 1, \
                   updated_at_ms = ?2 WHERE id = ?1 AND status = 'queued'",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        let claimed = read_run(&transaction, user_id, &run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        let (objective, report_timestamp_ms): (String, i64) = transaction
            .query_row(
                "SELECT snapshot_objective, report_timestamp_ms FROM loop_runs WHERE id = ?1",
                params![run_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(db_error)?;
        enqueue_run_projection(&transaction, user_id, &claimed, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(ClaimedJob {
            run: claimed,
            objective,
            report_timestamp_ms,
            fence,
            attempt: attempt + 1,
            worker_id: worker_id.to_string(),
        }))
    }

    /// Extend a claim this worker still owns. A false result means the claim was
    /// taken away and the worker must stop touching the Run.
    pub fn renew_loop_job(
        &self,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let connection = self.lock_connection()?;
        let changed = connection
            .execute(
                "UPDATE loop_run_jobs SET lease_until_ms = ?4, updated_at_ms = ?5 \
                 WHERE run_id = ?1 AND state = 'claimed' AND claimed_by = ?2 AND fence = ?3",
                params![run_id, worker_id, fence, now_ms + LEASE_MS, now_ms],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }
}
