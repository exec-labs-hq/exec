//! A person starting a Loop now, or resuming a paused pursuit.

use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::runs::{
    row_to_run, LoopRunAdmission, LoopRunSkipReason, RunRecord, RunTrigger, RUN_COLUMNS,
};
use super::super::{db_error, Store};
use super::pursuit::{
    insert_first_run, pursuit_deadline_ms, read_run_by_activation, read_startable, FirstRun,
    Resume, StartableLoop,
};
use super::schedule::next_due_after_ms;
use crate::loops::schedule::ScheduleState;

const MAX_REQUEST_ID_BYTES: usize = 128;
const MAX_MESSAGE_BYTES: usize = 4096;

fn live_run(
    transaction: &Transaction<'_>,
    user_id: &str,
    loop_id: &str,
) -> Result<Option<(RunRecord, LoopRunSkipReason)>, String> {
    transaction
        .query_row(
            &format!(
                "SELECT {RUN_COLUMNS},job.state FROM runs AS run
                 LEFT JOIN run_jobs AS job ON job.run_id=run.id
                 WHERE run.loop_id=?1 AND run.user_id=?2 AND run.phase<>'settled'
                 ORDER BY run.attempt_no DESC,run.id DESC LIMIT 1"
            ),
            params![loop_id, user_id],
            |row| {
                let run = row_to_run(row, 0)?.expect("selected Run exists");
                let state: Option<String> = row.get(23)?;
                let reason = match state.as_deref() {
                    Some("queued") => LoopRunSkipReason::RunAlreadyQueued,
                    Some(_) | None => LoopRunSkipReason::RunStillActive,
                };
                Ok((run, reason))
            },
        )
        .optional()
        .map_err(db_error)
}

fn valid_request(request_id: &str) -> Result<(), String> {
    if request_id.is_empty() || request_id.len() > MAX_REQUEST_ID_BYTES {
        return Err("Run input is not valid.".to_string());
    }
    Ok(())
}

/// A pursuit that stopped and is waiting for the person: its newest Run settled
/// with a pause reason and no later pursuit resumed it.
struct Paused {
    run_id: String,
    thread_id: Option<String>,
    summary: String,
}

fn paused_pursuit(
    transaction: &Transaction<'_>,
    user_id: &str,
    loop_id: &str,
    pursuit_id: &str,
) -> Result<Option<Paused>, String> {
    transaction
        .query_row(
            "SELECT run.id,run.thread_id,COALESCE(run.pause_summary,run.verdict_summary,'')
             FROM runs AS run
             WHERE run.loop_id=?1 AND run.user_id=?2 AND run.pursuit_id=?3
               AND run.phase='settled' AND run.pause_code IS NOT NULL
               AND run.attempt_no=(SELECT MAX(attempt_no) FROM runs
                                   WHERE loop_id=?1 AND pursuit_id=?3)
               AND NOT EXISTS(SELECT 1 FROM runs AS later
                              WHERE later.loop_id=?1 AND later.resumes_pursuit_id=?3)",
            params![loop_id, user_id, pursuit_id],
            |row| {
                Ok(Paused {
                    run_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    summary: row.get(2)?,
                })
            },
        )
        .optional()
        .map_err(db_error)
}

fn workspace_is_live(
    transaction: &Transaction<'_>,
    user_id: &str,
    thread_id: &str,
) -> Result<bool, String> {
    transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM threads WHERE id=?1 AND user_id=?2
                           AND state='active' AND deleted_at IS NULL)",
            params![thread_id, user_id],
            |row| row.get(0),
        )
        .map_err(db_error)
}

impl Store {
    /// Admit one pursuit the person asked for with `Run now`.
    pub fn admit_manual_loop_run(
        &self,
        user_id: &str,
        loop_id: &str,
        request_id: &str,
        now_ms: i64,
    ) -> Result<LoopRunAdmission, String> {
        valid_request(request_id)?;
        let activation_key = format!("manual:{user_id}:{request_id}");
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if let Some(run) = read_run_by_activation(&transaction, user_id, &activation_key)? {
            transaction.commit().map_err(db_error)?;
            return Ok(LoopRunAdmission::Existing(run));
        }
        let schedule = read_startable(&transaction, user_id, loop_id)?
            .ok_or_else(|| "Loop is unavailable.".to_string())?;
        if let Some((run, _)) = live_run(&transaction, user_id, loop_id)? {
            transaction.commit().map_err(db_error)?;
            return Ok(LoopRunAdmission::Existing(run));
        }
        let outcome = match start_checks(&schedule, now_ms) {
            Err(reason) => LoopRunAdmission::Skipped(reason),
            Ok(deadline_at_ms) => LoopRunAdmission::Admitted(insert_first_run(
                &transaction,
                &FirstRun {
                    schedule: &schedule,
                    trigger: RunTrigger::Manual,
                    activation_key: &activation_key,
                    scheduled_for_ms: None,
                    deadline_at_ms,
                    now_ms,
                    resume: None,
                },
            )?),
        };
        transaction.commit().map_err(db_error)?;
        Ok(outcome)
    }

    /// Start a new pursuit that continues a paused one in the same work tree.
    ///
    /// The person's answer, if any, goes into the first message. A system pause
    /// that this pursuit set is cleared; a pause the person chose is not.
    pub fn resume_loop_pursuit(
        &self,
        user_id: &str,
        loop_id: &str,
        pursuit_id: &str,
        message: Option<&str>,
        request_id: &str,
        now_ms: i64,
    ) -> Result<LoopRunAdmission, String> {
        valid_request(request_id)?;
        if message.is_some_and(|text| text.len() > MAX_MESSAGE_BYTES) {
            return Err("Run input is not valid.".to_string());
        }
        let activation_key = format!("resume:{user_id}:{request_id}");
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if let Some(run) = read_run_by_activation(&transaction, user_id, &activation_key)? {
            transaction.commit().map_err(db_error)?;
            return Ok(LoopRunAdmission::Existing(run));
        }
        let schedule = read_startable(&transaction, user_id, loop_id)?
            .ok_or_else(|| "Loop is unavailable.".to_string())?;
        if let Some((run, _)) = live_run(&transaction, user_id, loop_id)? {
            transaction.commit().map_err(db_error)?;
            return Ok(LoopRunAdmission::Existing(run));
        }
        let Some(paused) = paused_pursuit(&transaction, user_id, loop_id, pursuit_id)? else {
            transaction.commit().map_err(db_error)?;
            return Ok(LoopRunAdmission::Skipped(LoopRunSkipReason::NotPaused));
        };
        if let Some(thread_id) = &paused.thread_id {
            if !workspace_is_live(&transaction, user_id, thread_id)? {
                transaction.commit().map_err(db_error)?;
                return Ok(LoopRunAdmission::Skipped(
                    LoopRunSkipReason::WorkspaceRemoved,
                ));
            }
        }
        let deadline_at_ms = match start_checks(&schedule, now_ms) {
            Ok(deadline) => deadline,
            Err(reason) => {
                transaction.commit().map_err(db_error)?;
                return Ok(LoopRunAdmission::Skipped(reason));
            }
        };
        let run = insert_first_run(
            &transaction,
            &FirstRun {
                schedule: &schedule,
                trigger: RunTrigger::Manual,
                activation_key: &activation_key,
                scheduled_for_ms: None,
                deadline_at_ms,
                now_ms,
                resume: Some(Resume {
                    pursuit_id,
                    previous_run_id: &paused.run_id,
                    previous_summary: &paused.summary,
                    message,
                    thread_id: paused.thread_id.as_deref(),
                }),
            },
        )?;
        acknowledge_and_unpause(&transaction, &schedule, &paused.run_id, pursuit_id, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(LoopRunAdmission::Admitted(run))
    }
}

/// The agent must be chosen and the pursuit must fit before the next time.
fn start_checks(schedule: &StartableLoop, now_ms: i64) -> Result<i64, LoopRunSkipReason> {
    if schedule.settings.harness_id.is_none() {
        return Err(LoopRunSkipReason::AgentNotChosen);
    }
    pursuit_deadline_ms(schedule, now_ms).map_err(|_| LoopRunSkipReason::TooCloseToNextTime)
}

fn acknowledge_and_unpause(
    transaction: &Transaction<'_>,
    schedule: &StartableLoop,
    paused_run_id: &str,
    pursuit_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    transaction
        .execute(
            "UPDATE runs SET acknowledged_at_ms=?2 WHERE id=?1 AND acknowledged_at_ms IS NULL",
            params![paused_run_id, now_ms],
        )
        .map_err(db_error)?;
    let next_due_at_ms = match &schedule.schedule {
        Some(recurrence) => next_due_after_ms(recurrence, ScheduleState::Enabled, now_ms)?,
        None => None,
    };
    transaction
        .execute(
            "UPDATE loops SET schedule_state='enabled',next_due_at_ms=?3,pause_source=NULL,
                 pause_reason=NULL,paused_pursuit_id=NULL,version=version+1,updated_at_ms=?4
             WHERE id=?1 AND pause_source='system' AND paused_pursuit_id=?2",
            params![schedule.loop_id, pursuit_id, next_due_at_ms, now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}
