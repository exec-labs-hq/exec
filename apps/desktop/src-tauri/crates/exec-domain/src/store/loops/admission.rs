use super::*;

impl Store {
    /// Admit a scheduled occurrence, or record why it was skipped.
    ///
    /// `scheduled_for_ms` is the resolved UTC instant and is the occurrence's
    /// identity, so a clock that jumps backwards, or a reconciliation pass that
    /// runs twice, produces one Run rather than two.
    #[allow(clippy::too_many_arguments)]
    pub fn admit_scheduled_occurrence(
        &self,
        user_id: &str,
        loop_id: &str,
        scheduled_for_ms: i64,
        // missed: occurrences that passed without becoming Runs, each with its
        // own instant and its own reason. They are recorded rather than
        // admitted, because the person wanted this Loop to have run recently
        // and not to face a week of backlog. Recording them with the moment
        // they were due is what makes "it did not run on Tuesday" answerable.
        missed: &[MissedOccurrence],
        next_due_at_ms: Option<i64>,
        now_ms: i64,
    ) -> Result<Admission, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let record = read_loop(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        let key = format!("schedule:{user_id}:{loop_id}:{scheduled_for_ms}");
        let outcome = admit(
            &transaction,
            user_id,
            &record,
            TriggerKind::Schedule,
            Some(scheduled_for_ms),
            &key,
            now_ms,
        )?;
        // The cursor advances whether or not the occurrence was admitted. A
        // skipped occurrence that stayed due would be retried forever, and the
        // decision row is what preserves the fact that it happened.
        transaction
            .execute(
                "UPDATE loops SET schedule_cursor_ms = ?3, next_due_at_ms = ?4, updated_at_ms = ?5 \
                 WHERE id = ?1 AND user_id = ?2",
                params![loop_id, user_id, scheduled_for_ms, next_due_at_ms, now_ms],
            )
            .map_err(db_error)?;
        // Bounded: a Mac closed for a month owes its owner an explanation, not a
        // month of rows.
        for miss in missed.iter().take(MAX_RECORDED_SKIPS as usize) {
            record_decision(
                &transaction,
                loop_id,
                miss.occurrence_ms,
                &Admission::Skipped(miss.reason),
                now_ms,
            )?;
        }
        record_decision(
            &transaction,
            loop_id,
            Some(scheduled_for_ms),
            &outcome,
            now_ms,
        )?;
        transaction.commit().map_err(db_error)?;
        Ok(outcome)
    }

    /// Run now. `request_id` makes a retried command return the same Run instead
    /// of admitting a second one.
    pub fn start_loop_run(
        &self,
        user_id: &str,
        loop_id: &str,
        request_id: &str,
        now_ms: i64,
    ) -> Result<Admission, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let record = read_loop(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        let key = format!("manual:{user_id}:{request_id}");
        let outcome = admit(
            &transaction,
            user_id,
            &record,
            TriggerKind::RunNow,
            None,
            &key,
            now_ms,
        )?;
        record_decision(&transaction, loop_id, None, &outcome, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(outcome)
    }

    /// Stop a Run the person asked to stop.
    ///
    /// `preparing` is deliberately not stoppable. It is the one state that owns
    /// in-flight filesystem work, and stopping it would mean abandoning a
    /// half-created worktree with nobody responsible for it.
    pub fn stop_loop_run(
        &self,
        user_id: &str,
        run_id: &str,
        expected_version: i64,
        now_ms: i64,
    ) -> Result<RunRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        if run.version != expected_version {
            return Err("This Run changed since you loaded it. Reload and try again.".to_string());
        }
        match run.status {
            RunStatus::Preparing => {
                return Err("This Run is still preparing its workspace.".to_string())
            }
            status if status.is_terminal() => return Ok(run),
            _ => {}
        }
        transaction
            .execute(
                "UPDATE loop_run_jobs SET state = 'cancelled', claimed_by = NULL, \
                   lease_until_ms = NULL, updated_at_ms = ?2 \
                 WHERE run_id = ?1 AND state = 'queued'",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        settle_run(
            &transaction,
            user_id,
            run_id,
            RunStatus::Stopped,
            Some("stopped_by_person"),
            now_ms,
        )?;
        let updated = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        transaction.commit().map_err(db_error)?;
        Ok(updated)
    }

    /// Return a blocked Run to the queue after the person resolved what blocked
    /// it. Blocked is the only state this accepts: everything else is either
    /// already moving or already finished.
    pub fn retry_loop_run(
        &self,
        user_id: &str,
        run_id: &str,
        expected_version: i64,
        now_ms: i64,
    ) -> Result<RunRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        if run.version != expected_version {
            return Err("This Run changed since you loaded it. Reload and try again.".to_string());
        }
        if run.status != RunStatus::Blocked {
            return Err("Only a blocked Run can be retried.".to_string());
        }
        transaction
            .execute(
                "UPDATE loop_runs SET status = 'queued', reason_code = NULL, \
                   version = version + 1, updated_at_ms = ?2 WHERE id = ?1",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO loop_run_jobs(run_id, state, attempt, fence, not_before_ms, \
                   created_at_ms, updated_at_ms) \
                 VALUES(?1, 'queued', 0, 0, ?2, ?2, ?2) \
                 ON CONFLICT(run_id) DO UPDATE SET state = 'queued', attempt = 0, \
                   claimed_by = NULL, lease_until_ms = NULL, not_before_ms = ?2, \
                   last_reason_code = NULL, updated_at_ms = ?2",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        let updated = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        enqueue_run_projection(&transaction, user_id, &updated, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(updated)
    }
}
