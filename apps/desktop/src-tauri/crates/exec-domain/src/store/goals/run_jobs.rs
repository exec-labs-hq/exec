use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::run_notifications::enqueue_run_notification;
use super::runs::row_to_run;
use super::{enqueue_run_projection_in_transaction, ClaimedRunJob, RunRecord};

pub const RUN_JOB_LEASE_MS: i64 = 30_000;
pub const MAX_RUN_JOB_ATTEMPTS: i64 = 5;

fn backoff_ms(attempt: i64) -> i64 {
    (1_000_i64)
        .saturating_mul(2_i64.saturating_pow(attempt.clamp(0, 16) as u32))
        .min(60_000)
}

fn read_run(
    transaction: &Transaction<'_>,
    user_id: &str,
    run_id: &str,
) -> Result<Option<RunRecord>, String> {
    transaction
        .query_row(
            "SELECT id,goal_id,user_id,organization_id,repository_id,attempt_no,
                    trigger,thread_id,parent_conversation_id,phase,outcome,
                    brief_snapshot,max_run_seconds,report_timestamp_ms,
                    created_at_ms,updated_at_ms,version,
                    scheduled_for_ms,deadline_at_ms,started_at_ms,ended_at_ms,goal_version,reseat_count
             FROM runs WHERE id=?1 AND user_id=?2",
            params![run_id, user_id],
            |row| row_to_run(row, 0).map(|run| run.expect("selected Run exists")),
        )
        .optional()
        .map_err(db_error)
}

fn owns_claim(
    transaction: &Transaction<'_>,
    run_id: &str,
    worker_id: &str,
    fence: i64,
) -> Result<bool, String> {
    transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM run_jobs
             WHERE run_id=?1 AND state='claimed' AND claimed_by=?2 AND fence=?3)",
            params![run_id, worker_id, fence],
            |row| row.get(0),
        )
        .map_err(db_error)
}

fn settle_failed(
    transaction: &Transaction<'_>,
    user_id: &str,
    run_id: &str,
    reason_code: &str,
    now_ms: i64,
) -> Result<(), String> {
    transaction
        .execute(
            "UPDATE runs
             SET phase='settled',outcome='failed',ended_at_ms=?3,
                 version=version+1,updated_at_ms=?3
             WHERE id=?1 AND user_id=?2 AND phase<>'settled'",
            params![run_id, user_id, now_ms],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "UPDATE run_jobs SET last_reason_code=?2 WHERE run_id=?1",
            params![run_id, reason_code],
        )
        .map_err(db_error)?;
    if let Some(run) = read_run(transaction, user_id, run_id)? {
        enqueue_run_notification(transaction, &run, now_ms)?;
        enqueue_run_projection_in_transaction(transaction, &run, now_ms)?;
    }
    Ok(())
}

impl Store {
    /// Claim one queued Goal Run job under a fenced lease.
    pub fn claim_run_job(
        &self,
        user_id: &str,
        worker_id: &str,
        now_ms: i64,
    ) -> Result<Option<ClaimedRunJob>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let candidate: Option<(String, i64, i64)> = transaction
            .query_row(
                "SELECT job.run_id,job.fence,job.attempt
                 FROM run_jobs AS job
                 JOIN runs AS run ON run.id=job.run_id
                 JOIN goals AS goal ON goal.id=run.goal_id
                 WHERE job.state='queued' AND job.not_before_ms<=?1
                   AND run.user_id=?2 AND run.phase='planning'
                   AND goal.archived_at_ms IS NULL
                 ORDER BY run.created_at_ms,run.id LIMIT 1",
                params![now_ms, user_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((run_id, previous_fence, previous_attempt)) = candidate else {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        };
        let fence = previous_fence + 1;
        let changed = transaction
            .execute(
                "UPDATE run_jobs
                 SET state='claimed',claimed_by=?2,lease_until_ms=?3,fence=?4,
                     attempt=attempt+1,updated_at_ms=?5
                 WHERE run_id=?1 AND state='queued'",
                params![&run_id, worker_id, now_ms + RUN_JOB_LEASE_MS, fence, now_ms],
            )
            .map_err(db_error)?;
        if changed != 1 {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        }
        transaction
            .execute(
                "UPDATE runs SET phase='preparing',version=version+1,updated_at_ms=?2
                 WHERE id=?1 AND phase='planning'",
                params![&run_id, now_ms],
            )
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, &run_id)?
            .ok_or_else(|| "Run is unavailable.".to_string())?;
        enqueue_run_projection_in_transaction(&transaction, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(ClaimedRunJob {
            objective: run.brief_snapshot.clone(),
            report_timestamp_ms: run.report_timestamp_ms,
            run,
            fence,
            attempt: previous_attempt + 1,
            worker_id: worker_id.to_string(),
        }))
    }

    /// Renew a still-owned Run job lease.
    pub fn renew_run_job(
        &self,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE run_jobs SET lease_until_ms=?4,updated_at_ms=?5
                 WHERE run_id=?1 AND state='claimed' AND claimed_by=?2 AND fence=?3",
                params![run_id, worker_id, fence, now_ms + RUN_JOB_LEASE_MS, now_ms],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    /// Recover expired fenced leases and settle elapsed running deadlines.
    pub fn reconcile_run_jobs(&self, user_id: &str, now_ms: i64) -> Result<usize, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let expired = {
            let mut statement = transaction
                .prepare(
                    "SELECT job.run_id,job.attempt,run.parent_conversation_id FROM run_jobs AS job
                     JOIN runs AS run ON run.id=job.run_id
                     WHERE job.state='claimed' AND job.lease_until_ms<=?1 AND run.user_id=?2",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![now_ms, user_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                })
                .map_err(db_error)?;
            rows.collect::<rusqlite::Result<Vec<(String, i64, Option<String>)>>>()
                .map_err(db_error)?
        };
        let mut changed = 0;
        for (run_id, attempt, parent_conversation_id) in expired {
            changed += 1;
            if parent_conversation_id.is_some() || attempt >= MAX_RUN_JOB_ATTEMPTS {
                let reason_code = if parent_conversation_id.is_some() {
                    "parent_bound_before_start_expired"
                } else {
                    "setup_attempts_exhausted"
                };
                transaction
                    .execute(
                        "UPDATE run_jobs SET state='dead',claimed_by=NULL,lease_until_ms=NULL,
                           fence=fence+1,last_reason_code=?2,updated_at_ms=?3
                         WHERE run_id=?1",
                        params![&run_id, reason_code, now_ms],
                    )
                    .map_err(db_error)?;
                settle_failed(&transaction, user_id, &run_id, reason_code, now_ms)?;
            } else {
                transaction
                    .execute(
                        "UPDATE run_jobs SET state='queued',claimed_by=NULL,lease_until_ms=NULL,
                           fence=fence+1,not_before_ms=?3,last_reason_code='lease_expired',updated_at_ms=?2
                         WHERE run_id=?1",
                        params![&run_id, now_ms, now_ms + backoff_ms(attempt)],
                    )
                    .map_err(db_error)?;
                transaction
                    .execute(
                        "UPDATE runs SET phase='planning',version=version+1,updated_at_ms=?2
                         WHERE id=?1 AND phase='preparing'",
                        params![&run_id, now_ms],
                    )
                    .map_err(db_error)?;
                if let Some(run) = read_run(&transaction, user_id, &run_id)? {
                    enqueue_run_projection_in_transaction(&transaction, &run, now_ms)?;
                }
            }
        }
        let overdue = {
            let mut statement = transaction
                .prepare(
                    "SELECT id FROM runs
                     WHERE user_id=?1 AND phase='running' AND deadline_at_ms IS NOT NULL
                       AND deadline_at_ms<=?2",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![user_id, now_ms], |row| row.get::<_, String>(0))
                .map_err(db_error)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_error)?
        };
        for run_id in overdue {
            changed += 1;
            transaction
                .execute(
                    "UPDATE runs SET phase='settled',outcome='time_limit_exceeded',ended_at_ms=?3,
                       version=version+1,updated_at_ms=?3 WHERE id=?1 AND user_id=?2",
                    params![&run_id, user_id, now_ms],
                )
                .map_err(db_error)?;
            if let Some(run) = read_run(&transaction, user_id, &run_id)? {
                enqueue_run_notification(&transaction, &run, now_ms)?;
                enqueue_run_projection_in_transaction(&transaction, &run, now_ms)?;
            }
        }
        transaction.commit().map_err(db_error)?;
        Ok(changed)
    }

    /// Settle a claimed setup job as failed only when its fence is current.
    pub fn fail_run_job(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        reason_code: &str,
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
                "UPDATE run_jobs SET state='dead',claimed_by=NULL,lease_until_ms=NULL,
                   last_reason_code=?2,updated_at_ms=?3 WHERE run_id=?1",
                params![run_id, reason_code, now_ms],
            )
            .map_err(db_error)?;
        settle_failed(&transaction, user_id, run_id, reason_code, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }
}
