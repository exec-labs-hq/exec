use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::runs::{row_to_run, RunRecord, RUN_COLUMNS};
use super::super::{db_error, Store};
use super::pause_run;
use super::run_job_types::parse_run_isolation;
use super::ClaimedRunJob;
use crate::loops::failure::{PauseCode, PauseFacts};

pub const RUN_JOB_LEASE_MS: i64 = 30_000;
pub const MAX_RUN_JOB_ATTEMPTS: i64 = 5;

fn backoff_ms(attempt: i64) -> i64 {
    (1_000_i64)
        .saturating_mul(2_i64.saturating_pow(attempt.clamp(0, 16) as u32))
        .min(60_000)
}

fn read_run_with_isolation(
    transaction: &Transaction<'_>,
    user_id: &str,
    run_id: &str,
) -> Result<
    Option<(
        RunRecord,
        crate::loops::settings::IsolationMode,
        Option<String>,
    )>,
    String,
> {
    transaction
        .query_row(
            &format!(
                "SELECT {RUN_COLUMNS},run.isolation_mode,run.sandbox_profile
                 FROM runs AS run WHERE run.id=?1 AND run.user_id=?2"
            ),
            params![run_id, user_id],
            |row| {
                let run = row_to_run(row, 0)?.expect("selected Run exists");
                let width = row.as_ref().column_count();
                let (mode, profile) =
                    parse_run_isolation(row.get(width - 2)?, row.get(width - 1)?)?;
                Ok((run, mode, profile))
            },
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
    code: PauseCode,
    facts: &PauseFacts,
    now_ms: i64,
) -> Result<(), String> {
    pause_run(transaction, user_id, run_id, code, facts, None, now_ms)?;
    transaction
        .execute(
            "UPDATE run_jobs SET state='dead',last_reason_code=?2 WHERE run_id=?1",
            params![run_id, code.as_str()],
        )
        .map_err(db_error)?;
    Ok(())
}

impl Store {
    /// Claim one queued Loop Run job under a fenced lease.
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
                 JOIN loops AS lp ON lp.id=run.loop_id
                 WHERE job.state='queued' AND job.not_before_ms<=?1
                   AND run.user_id=?2 AND run.phase='queued'
                   AND lp.archived_at_ms IS NULL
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
                "UPDATE runs SET phase='preparing',start_attempt=MAX(start_attempt,1),
                     version=version+1,updated_at_ms=?2
                 WHERE id=?1 AND phase='queued'",
                params![&run_id, now_ms],
            )
            .map_err(db_error)?;
        let (run, isolation_mode, sandbox_profile) =
            read_run_with_isolation(&transaction, user_id, &run_id)?
                .ok_or_else(|| "Run is unavailable.".to_string())?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(ClaimedRunJob {
            objective: run.brief_snapshot.clone(),
            report_timestamp_ms: run.report_timestamp_ms,
            isolation_mode,
            sandbox_profile,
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
                    "SELECT job.run_id,job.attempt FROM run_jobs AS job
                     JOIN runs AS run ON run.id=job.run_id
                     WHERE job.state='claimed' AND job.lease_until_ms<=?1 AND run.user_id=?2",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![now_ms, user_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })
                .map_err(db_error)?;
            rows.collect::<rusqlite::Result<Vec<(String, i64)>>>()
                .map_err(db_error)?
        };
        let mut changed = 0;
        for (run_id, attempt) in expired {
            changed += 1;
            if attempt >= MAX_RUN_JOB_ATTEMPTS {
                transaction
                    .execute(
                        "UPDATE run_jobs SET state='dead',claimed_by=NULL,lease_until_ms=NULL,
                           fence=fence+1,updated_at_ms=?2 WHERE run_id=?1",
                        params![&run_id, now_ms],
                    )
                    .map_err(db_error)?;
                let facts = PauseFacts {
                    error: Some("the start was claimed five times without finishing".into()),
                    ..PauseFacts::default()
                };
                settle_failed(
                    &transaction,
                    user_id,
                    &run_id,
                    PauseCode::InternalError,
                    &facts,
                    now_ms,
                )?;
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
                        "UPDATE runs SET phase='queued',version=version+1,updated_at_ms=?2
                         WHERE id=?1 AND phase='preparing'",
                        params![&run_id, now_ms],
                    )
                    .map_err(db_error)?;
            }
        }
        transaction.commit().map_err(db_error)?;
        Ok(changed)
    }

    /// Pause the pursuit of a claimed Run, only while the claim's fence is current.
    pub fn fail_run_job(
        &self,
        claimed: &ClaimedRunJob,
        code: PauseCode,
        facts: &PauseFacts,
        now_ms: i64,
    ) -> Result<bool, String> {
        let user_id = &claimed.run.user_id;
        let run_id = &claimed.run.id;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if !owns_claim(&transaction, run_id, &claimed.worker_id, claimed.fence)? {
            transaction.commit().map_err(db_error)?;
            return Ok(false);
        }
        settle_failed(&transaction, user_id, run_id, code, facts, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }
}
