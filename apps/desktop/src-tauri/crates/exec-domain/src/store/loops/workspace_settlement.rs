use super::*;

impl Store {
    /// Settle a successful preparation: the workspace exists, the report is
    /// written, and the Run is ready for a person to look at.
    ///
    /// Everything lands in one transaction, including the deadline, the report
    /// metadata, the notification effect, and the projection owed to the team. A
    /// Run that was ready but whose report was not recorded would show a person a
    /// workspace with nothing explaining it.
    #[allow(clippy::too_many_arguments)]
    pub fn settle_loop_run_ready(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        report: &ReportRecord,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if !owns_claim(&transaction, run_id, worker_id, fence)? {
            transaction.commit().map_err(db_error)?;
            return Ok(false);
        }
        let max_run_seconds: i64 = transaction
            .query_row(
                "SELECT snapshot_max_run_seconds FROM loop_runs WHERE id = ?1",
                params![run_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE loop_runs SET status = 'ready', started_at_ms = ?2, deadline_at_ms = ?3, \
                   reason_code = NULL, version = version + 1, updated_at_ms = ?2 \
                 WHERE id = ?1 AND status = 'preparing'",
                params![run_id, now_ms, now_ms + max_run_seconds * 1000],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE loop_workspaces SET state = 'provisioned', updated_at_ms = ?2 \
                 WHERE loop_id = (SELECT loop_id FROM loop_runs WHERE id = ?1)",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO loop_run_reports(run_id, relative_path, byte_length, sha256, \
                   written_at_ms, commit_sha) \
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6) \
                 ON CONFLICT(run_id) DO UPDATE SET relative_path = ?2, byte_length = ?3, \
                   sha256 = ?4, written_at_ms = ?5, commit_sha = ?6",
                params![
                    run_id,
                    report.relative_path,
                    report.byte_length,
                    report.sha256,
                    now_ms,
                    report.commit_sha,
                ],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE loop_run_jobs SET state = 'succeeded', claimed_by = NULL, \
                   lease_until_ms = NULL, updated_at_ms = ?2 WHERE run_id = ?1",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        queue_notification(&transaction, &run, now_ms)?;
        enqueue_run_projection(&transaction, user_id, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Return a Run to the queue after a setup failure that may succeed later,
    /// releasing its capacity before the backoff so the slot is not held by
    /// something that is not running.
    #[allow(clippy::too_many_arguments)]
    pub fn requeue_loop_run(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        reason_code: &str,
        attempt: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if !owns_claim(&transaction, run_id, worker_id, fence)? {
            transaction.commit().map_err(db_error)?;
            return Ok(false);
        }
        transaction
            .execute(
                "UPDATE loop_run_jobs SET state = 'queued', claimed_by = NULL, \
                   lease_until_ms = NULL, not_before_ms = ?3, last_reason_code = ?2, \
                   updated_at_ms = ?4 WHERE run_id = ?1",
                params![run_id, reason_code, now_ms + backoff_ms(attempt), now_ms],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE loop_runs SET status = 'queued', version = version + 1, updated_at_ms = ?2 \
                 WHERE id = ?1 AND status = 'preparing'",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        enqueue_run_projection(&transaction, user_id, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Finish a Run that cannot proceed.
    ///
    /// `blocked` means a person can fix the cause and retry; `failed` means they
    /// cannot. Both keep whatever was already created, and both must carry a
    /// reason code, because a state somebody is expected to act on has to say
    /// what happened.
    #[allow(clippy::too_many_arguments)]
    pub fn fail_loop_run(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        status: RunStatus,
        reason_code: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        debug_assert!(matches!(status, RunStatus::Blocked | RunStatus::Failed));
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if !owns_claim(&transaction, run_id, worker_id, fence)? {
            transaction.commit().map_err(db_error)?;
            return Ok(false);
        }
        transaction
            .execute(
                "UPDATE loop_run_jobs SET state = 'dead', claimed_by = NULL, lease_until_ms = NULL, \
                   last_reason_code = ?2, updated_at_ms = ?3 WHERE run_id = ?1",
                params![run_id, reason_code, now_ms],
            )
            .map_err(db_error)?;
        settle_run(
            &transaction,
            user_id,
            run_id,
            status,
            Some(reason_code),
            now_ms,
        )?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "That Run is no longer available.".to_string())?;
        queue_notification(&transaction, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }
}
