//! A person starting a Loop now.

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use super::super::runs::{
    row_to_run, LoopRunAdmission, LoopRunSkipReason, RunRecord, RunTrigger, RUN_COLUMNS,
};
use super::super::{db_error, Store};
use super::pursuit::{
    insert_first_run, pursuit_deadline_ms, read_run_by_activation, read_startable, FirstRun,
    StartableLoop,
};

const MAX_REQUEST_ID_BYTES: usize = 128;

pub(super) fn live_run(
    connection: &Connection,
    user_id: &str,
    loop_id: &str,
) -> Result<Option<(RunRecord, LoopRunSkipReason)>, String> {
    connection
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
                let state: Option<String> = row.get(row.as_ref().column_count() - 1)?;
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

pub(super) fn valid_request(request_id: &str) -> Result<(), String> {
    if request_id.is_empty() || request_id.len() > MAX_REQUEST_ID_BYTES {
        return Err("Run input is not valid.".to_string());
    }
    Ok(())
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
}

/// The agent must be chosen and the pursuit must fit before the next time.
pub(super) fn start_checks(
    schedule: &StartableLoop,
    now_ms: i64,
) -> Result<i64, LoopRunSkipReason> {
    if schedule.settings.harness_id.is_none() {
        return Err(LoopRunSkipReason::AgentNotChosen);
    }
    pursuit_deadline_ms(schedule, now_ms).map_err(|_| LoopRunSkipReason::TooCloseToNextTime)
}
