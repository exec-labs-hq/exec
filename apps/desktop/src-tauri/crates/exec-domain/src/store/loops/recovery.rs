use super::*;

impl Store {
    /// Recover claims whose lease expired, and settle Runs whose deadline passed.
    ///
    /// Both are lazy on purpose. Exec is not running while the Mac sleeps, so the
    /// only honest model is that these facts are discovered on the next pass
    /// rather than delivered by a timer that was never allowed to fire.
    ///
    /// Returns the number of rows it changed, which is what the caller uses to
    /// decide whether to wake the workers again.
    pub fn reconcile_loop_state(&self, user_id: &str, now_ms: i64) -> Result<usize, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let mut changed = 0usize;

        // An expired lease: bump the fence so the old worker can no longer settle
        // anything, then queue the job again. Every side effect a starter performs
        // is idempotent under the Run id, so re-running is safe and proving what
        // the previous worker did is unnecessary.
        let expired: Vec<(String, i64)> = {
            let mut statement = transaction
                .prepare(
                    "SELECT j.run_id, j.attempt FROM loop_run_jobs j \
                     JOIN loop_runs r ON r.id = j.run_id \
                     WHERE j.state = 'claimed' AND j.lease_until_ms <= ?1 AND r.user_id = ?2",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![now_ms, user_id], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .map_err(db_error)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_error)?
        };
        for (run_id, attempt) in expired {
            changed += 1;
            if attempt >= MAX_JOB_ATTEMPTS {
                transaction
                    .execute(
                        "UPDATE loop_run_jobs SET state = 'dead', claimed_by = NULL, \
                           lease_until_ms = NULL, fence = fence + 1, \
                           last_reason_code = 'setup_attempts_exhausted', updated_at_ms = ?2 \
                         WHERE run_id = ?1",
                        params![run_id, now_ms],
                    )
                    .map_err(db_error)?;
                settle_run(
                    &transaction,
                    user_id,
                    &run_id,
                    RunStatus::Failed,
                    Some("setup_attempts_exhausted"),
                    now_ms,
                )?;
            } else {
                transaction
                    .execute(
                        "UPDATE loop_run_jobs SET state = 'queued', claimed_by = NULL, \
                           lease_until_ms = NULL, fence = fence + 1, not_before_ms = ?3, \
                           last_reason_code = 'lease_expired', updated_at_ms = ?2 \
                         WHERE run_id = ?1",
                        params![run_id, now_ms, now_ms + backoff_ms(attempt)],
                    )
                    .map_err(db_error)?;
                transaction
                    .execute(
                        "UPDATE loop_runs SET status = 'queued', version = version + 1, \
                           updated_at_ms = ?2 WHERE id = ?1 AND status = 'preparing'",
                        params![run_id, now_ms],
                    )
                    .map_err(db_error)?;
            }
        }

        // A Run whose configured limit has passed. It owns no process to stop, so
        // this is purely a settlement: release the place it was holding and tell
        // the person, while leaving the workspace and report intact.
        let overdue: Vec<String> = collect_ids(
            &transaction,
            "SELECT id FROM loop_runs WHERE user_id = ?1 AND status = 'ready' \
             AND deadline_at_ms IS NOT NULL AND deadline_at_ms <= ?2",
            params![user_id, now_ms],
        )?;
        for run_id in overdue {
            changed += 1;
            settle_run(
                &transaction,
                user_id,
                &run_id,
                RunStatus::TimeLimitExceeded,
                Some("time_limit_reached"),
                now_ms,
            )?;
            if let Some(run) = read_run(&transaction, user_id, &run_id)? {
                queue_notification(&transaction, &run, now_ms)?;
            }
        }
        transaction.commit().map_err(db_error)?;
        Ok(changed)
    }
}
