//! Resuming a paused pursuit: a new pursuit in the same work tree, started only
//! when a person asks, and refused whenever going on would be wrong.

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};

use super::super::runs::{LoopRunAdmission, LoopRunSkipReason, RunRecord, RunTrigger};
use super::super::{db_error, Store};
use super::manual_admission::{live_run, start_checks, valid_request};
use super::pursuit::{
    insert_first_run, read_run_by_activation, read_startable, FirstRun, Resume, StartableLoop,
};
use super::run_job_types::parse_run_isolation;
use super::schedule::next_due_after_ms;
use crate::loops::schedule::ScheduleState;
use crate::loops::settings::IsolationMode;
use crate::runs::RunPhase;

const MAX_MESSAGE_BYTES: usize = 4096;

/// First later Run that resumed the pursuit of the outer `run` row.
pub(super) const RESUMED_BY: &str = "(SELECT later.id FROM runs AS later
    WHERE later.loop_id=run.loop_id AND later.user_id=run.user_id
      AND later.resumes_pursuit_id=run.pursuit_id AND later.attempt_no>run.attempt_no
    ORDER BY later.attempt_no LIMIT 1)";

pub(super) fn is_waiting_on_person(phase: &str, has_pause: bool, resumed_by: Option<&str>) -> bool {
    phase == RunPhase::Settled.as_str() && has_pause && resumed_by.is_none()
}

/// A pursuit that stopped and is waiting for the person: its newest Run settled
/// with a pause reason and no later pursuit resumed it.
pub(super) struct Paused {
    pub run_id: String,
    pub thread_id: Option<String>,
    pub summary: String,
    pub awaiting_input: bool,
    pub isolation_mode: IsolationMode,
    pub sandbox_profile: Option<String>,
}

fn paused_pursuit(
    transaction: &Connection,
    user_id: &str,
    loop_id: &str,
    pursuit_id: &str,
) -> Result<Option<Paused>, String> {
    transaction
        .query_row(
            "SELECT run.id,run.thread_id,COALESCE(run.pause_summary,run.verdict_summary,''),run.pause_code,
                    run.isolation_mode,run.sandbox_profile
             FROM runs AS run
             WHERE run.loop_id=?1 AND run.user_id=?2 AND run.pursuit_id=?3
               AND run.phase='settled' AND run.pause_code IS NOT NULL
               AND run.attempt_no=(SELECT MAX(attempt_no) FROM runs
                                   WHERE loop_id=?1 AND pursuit_id=?3)
               AND NOT EXISTS(SELECT 1 FROM runs AS later
                              WHERE later.loop_id=?1 AND later.resumes_pursuit_id=?3)",
            params![loop_id, user_id, pursuit_id],
            |row| {
                let (isolation_mode, sandbox_profile) =
                    parse_run_isolation(row.get(4)?, row.get(5)?)?;
                Ok(Paused {
                    run_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    summary: row.get(2)?,
                    awaiting_input: crate::loops::failure::PauseCode::parse(&row.get::<_, String>(3)?)
                        .map(|code| code.copy(&Default::default(), None).awaiting_input)
                        .ok_or(rusqlite::Error::InvalidQuery)?,
                    isolation_mode,
                    sandbox_profile,
                })
            },
        )
        .optional()
        .map_err(db_error)
}

fn workspace_is_live(
    transaction: &Connection,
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

/// Where a request to resume stands.
pub(super) enum Gate {
    /// Another pursuit of this Loop is already live.
    Live(Box<RunRecord>),
    Refused(LoopRunSkipReason),
    /// Resuming may go ahead, with this much time.
    Open {
        paused: Paused,
        deadline_at_ms: i64,
    },
}

/// Every rule for resuming, in one place, so the Run page shows exactly the
/// refusal the button would meet.
pub(super) fn resume_gate(
    connection: &Connection,
    user_id: &str,
    schedule: &StartableLoop,
    pursuit_id: &str,
    now_ms: i64,
) -> Result<Gate, String> {
    if let Some((run, _)) = live_run(connection, user_id, &schedule.loop_id)? {
        return Ok(Gate::Live(Box::new(run)));
    }
    let Some(paused) = paused_pursuit(connection, user_id, &schedule.loop_id, pursuit_id)? else {
        return Ok(Gate::Refused(LoopRunSkipReason::NotPaused));
    };
    if let Some(thread_id) = &paused.thread_id {
        if !workspace_is_live(connection, user_id, thread_id)? {
            return Ok(Gate::Refused(LoopRunSkipReason::WorkspaceRemoved));
        }
    }
    match start_checks(schedule, now_ms) {
        Ok(deadline_at_ms) => Ok(Gate::Open {
            paused,
            deadline_at_ms,
        }),
        Err(reason) => Ok(Gate::Refused(reason)),
    }
}

impl Store {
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
        let (paused, deadline_at_ms) =
            match resume_gate(&transaction, user_id, &schedule, pursuit_id, now_ms)? {
                Gate::Live(run) => {
                    transaction.commit().map_err(db_error)?;
                    return Ok(LoopRunAdmission::Existing(*run));
                }
                Gate::Refused(reason) => {
                    transaction.commit().map_err(db_error)?;
                    return Ok(LoopRunAdmission::Skipped(reason));
                }
                Gate::Open {
                    paused,
                    deadline_at_ms,
                } => (paused, deadline_at_ms),
            };
        if paused.awaiting_input && message.is_none_or(|text| text.trim().is_empty()) {
            return Err("Run input is not valid.".to_string());
        }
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
                    isolation_mode: paused.isolation_mode,
                    sandbox_profile: paused.sandbox_profile.as_deref(),
                }),
            },
        )?;
        acknowledge_and_unpause(&transaction, &schedule, &paused.run_id, pursuit_id, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(LoopRunAdmission::Admitted(run))
    }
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
