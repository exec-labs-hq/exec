//! What the Loop engine asks every second, each answer bounded and indexed.

use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::runs::{row_to_run, RUN_COLUMNS};
use super::super::{db_error, Store};
use super::events::append_event;
use super::run_job_types::parse_run_isolation;
use super::ClaimedRunJob;

/// A live Run whose pursuit ran out of time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverdueRun {
    pub user_id: String,
    pub run_id: String,
    pub conversation_id: Option<String>,
    pub start_attempt: i64,
    /// The Loop's own limit, for the words of the pause.
    pub time_limit_seconds: Option<i64>,
}

/// What a Run was admitted to be launched with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunLaunch {
    pub spec_json: String,
    pub pursuit_deadline_at_ms: i64,
    pub start_attempt: i64,
}

/// A settled Run whose session nobody has asked to close yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnclosedRun {
    pub user_id: String,
    pub run_id: String,
    pub conversation_id: String,
}

impl Store {
    /// Jobs this engine has claimed and not yet bound, oldest first.
    pub fn claimed_run_jobs(
        &self,
        worker_id: &str,
        limit: i64,
    ) -> Result<Vec<ClaimedRunJob>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {RUN_COLUMNS},job.fence,job.attempt,run.isolation_mode,run.sandbox_profile
                 FROM run_jobs AS job JOIN runs AS run ON run.id=job.run_id
                 WHERE job.state='claimed' AND job.claimed_by=?1 AND run.phase='preparing'
                 ORDER BY run.created_at_ms,run.id LIMIT ?2"
            ))
            .map_err(db_error)?;
        let worker = worker_id.to_string();
        let rows = statement
            .query_map(params![worker_id, limit.clamp(1, 50)], |row| {
                let run = row_to_run(row, 0)?.expect("selected Run exists");
                let width = row.as_ref().column_count();
                let (isolation_mode, sandbox_profile) =
                    parse_run_isolation(row.get(width - 2)?, row.get(width - 1)?)?;
                Ok(ClaimedRunJob {
                    objective: run.brief_snapshot.clone(),
                    report_timestamp_ms: run.report_timestamp_ms,
                    isolation_mode,
                    sandbox_profile,
                    run,
                    fence: row.get(width - 4)?,
                    attempt: row.get(width - 3)?,
                    worker_id: worker.clone(),
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Put a claimed Run back in the queue to try again later, while the claim's
    /// fence is current. `next_attempt` starts a new start request, so the old
    /// one is never confused with the retry.
    pub fn defer_run_job(
        &self,
        claimed: &ClaimedRunJob,
        delay_ms: i64,
        next_attempt: bool,
        reason: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE run_jobs SET state='queued',claimed_by=NULL,lease_until_ms=NULL,
                   fence=fence+1,not_before_ms=?4,last_reason_code='deferred',updated_at_ms=?5
                 WHERE run_id=?1 AND state='claimed' AND claimed_by=?2 AND fence=?3",
                params![
                    claimed.run.id,
                    claimed.worker_id,
                    claimed.fence,
                    now_ms + delay_ms,
                    now_ms
                ],
            )
            .map_err(db_error)?;
        if changed == 0 {
            transaction.commit().map_err(db_error)?;
            return Ok(false);
        }
        transaction
            .execute(
                "UPDATE runs SET phase='queued',start_attempt=start_attempt+?2,version=version+1,updated_at_ms=?3
                 WHERE id=?1 AND phase='preparing'",
                params![claimed.run.id, i64::from(next_attempt), now_ms],
            )
            .map_err(db_error)?;
        append_event(&transaction, &claimed.run.id, "retry", None, reason, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Live Loop Runs whose pursuit deadline has passed.
    pub fn overdue_pursuit_runs(&self, now_ms: i64, limit: i64) -> Result<Vec<OverdueRun>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT run.user_id,run.id,run.parent_conversation_id,run.start_attempt,lp.time_limit_seconds
                 FROM runs AS run JOIN loops AS lp ON lp.id=run.loop_id
                 WHERE run.phase<>'settled'
                   AND run.pursuit_deadline_at_ms IS NOT NULL AND run.pursuit_deadline_at_ms<=?1
                 ORDER BY run.pursuit_deadline_at_ms LIMIT ?2",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![now_ms, limit.clamp(1, 50)], |row| {
                Ok(OverdueRun {
                    user_id: row.get(0)?,
                    run_id: row.get(1)?,
                    conversation_id: row.get(2)?,
                    start_attempt: row.get(3)?,
                    time_limit_seconds: row.get(4)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// The frozen launch of a Run, for submitting it to the session service.
    pub fn run_launch(&self, user_id: &str, run_id: &str) -> Result<Option<RunLaunch>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT run.start_spec_json,run.pursuit_deadline_at_ms,run.start_attempt FROM runs run
                 JOIN loops lp ON lp.id=run.loop_id AND lp.user_id=run.user_id
                 JOIN repositories repository ON repository.id=lp.repository_id AND repository.user_id=run.user_id
                 WHERE run.id=?1 AND run.user_id=?2
                   AND lp.archived_at_ms IS NULL AND repository.deleted_at IS NULL
                   AND run.start_spec_json IS NOT NULL AND run.pursuit_deadline_at_ms IS NOT NULL",
                params![run_id, user_id],
                |row| {
                    Ok(RunLaunch {
                        spec_json: row.get(0)?,
                        pursuit_deadline_at_ms: row.get(1)?,
                        start_attempt: row.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// Settled Loop Runs whose session is open and has no stop requested yet.
    pub fn settled_runs_unclosed(&self, limit: i64) -> Result<Vec<UnclosedRun>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT run.user_id,run.id,run.parent_conversation_id
                 FROM runs AS run
                 JOIN agent_start_requests AS request ON request.conversation_id=run.parent_conversation_id
                 WHERE run.loop_id IS NOT NULL AND run.phase='settled'
                   AND request.closed_at_ms IS NULL AND request.stop_requested_at_ms IS NULL
                   AND request.state='prompted'
                 ORDER BY run.ended_at_ms LIMIT ?1",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([limit.clamp(1, 50)], |row| {
                Ok(UnclosedRun {
                    user_id: row.get(0)?,
                    run_id: row.get(1)?,
                    conversation_id: row.get(2)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Loop Runs with a bound session. At boot none of them has one any more.
    pub fn running_loop_runs(&self, limit: i64) -> Result<Vec<(String, String)>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT user_id,id FROM runs
                 WHERE loop_id IS NOT NULL AND phase IN ('running','needs_human')
                 ORDER BY created_at_ms LIMIT ?1",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([limit.clamp(1, 200)], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
