use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::notifications::{upsert_within, NotificationWrite};
use super::super::{db_error, Store};
use super::pursuit::{
    insert_first_run, pursuit_deadline_ms, read_run_by_activation as read_run_for_activation,
    FirstRun,
};
use super::schedule::{next_due_after_ms, schedule_from_row, SCHEDULE_COLUMNS};
use super::schedule_decisions::{
    live_run_skip_reason, record_schedule_decision, MAX_RECORDED_MISSES,
};
use super::{LoopSchedule, LoopScheduleAdmission, LoopScheduleSkipReason, MissedLoopOccurrence};
use crate::store::runs::{RunRecord, RunTrigger};

/// Admit Run 1 of a pursuit for one scheduled occurrence, or say why not.
fn admit_pursuit(
    transaction: &rusqlite::Transaction<'_>,
    schedule: &LoopSchedule,
    activation_key: &str,
    scheduled_for_ms: i64,
    now_ms: i64,
) -> Result<Result<RunRecord, LoopScheduleSkipReason>, String> {
    if schedule.settings.harness_id.is_none() {
        return Ok(Err(LoopScheduleSkipReason::AgentNotChosen));
    }
    let Ok(deadline_at_ms) = pursuit_deadline_ms(&schedule.into(), now_ms) else {
        return Ok(Err(LoopScheduleSkipReason::TooCloseToNextTime));
    };
    insert_first_run(
        transaction,
        &FirstRun {
            schedule: &schedule.into(),
            trigger: RunTrigger::Schedule,
            activation_key,
            scheduled_for_ms: Some(scheduled_for_ms),
            deadline_at_ms,
            now_ms,
            resume: None,
        },
    )
    .map(Ok)
}

pub(super) fn read_loop_schedule(
    transaction: &rusqlite::Transaction<'_>,
    user_id: &str,
    loop_id: &str,
) -> Result<Option<LoopSchedule>, String> {
    transaction
        .query_row(
            &format!(
                "SELECT {SCHEDULE_COLUMNS}
                 FROM loops AS lp
                 JOIN repositories AS repository
                   ON repository.id=lp.repository_id
                  AND repository.user_id=lp.user_id
                  AND repository.deleted_at IS NULL
                 WHERE lp.id=?1 AND lp.user_id=?2 AND lp.archived_at_ms IS NULL
                   AND lp.schedule_json IS NOT NULL AND lp.schedule_state IS NOT NULL
                   AND lp.time_limit_seconds IS NOT NULL"
            ),
            params![loop_id, user_id],
            schedule_from_row,
        )
        .optional()
        .map_err(db_error)
}

fn advance_schedule(
    transaction: &rusqlite::Transaction<'_>,
    schedule: &LoopSchedule,
    scheduled_for_ms: i64,
    next_due_at_ms: Option<i64>,
    now_ms: i64,
) -> Result<(), String> {
    transaction
        .execute(
            "UPDATE loops
             SET schedule_cursor_ms=?3,next_due_at_ms=?4,version=version+1,updated_at_ms=?5
             WHERE id=?1 AND user_id=?2 AND archived_at_ms IS NULL",
            params![
                &schedule.loop_id,
                &schedule.user_id,
                scheduled_for_ms,
                next_due_at_ms,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    Ok(())
}

impl Store {
    /// Admit one occurrence with the scheduler's resolved next due time and misses.
    #[allow(clippy::too_many_arguments)]
    pub fn admit_loop_occurrence(
        &self,
        user_id: &str,
        loop_id: &str,
        scheduled_for_ms: i64,
        missed: &[MissedLoopOccurrence],
        next_due_at_ms: Option<i64>,
        now_ms: i64,
    ) -> Result<LoopScheduleAdmission, String> {
        let activation_key = format!("schedule:{user_id}:{loop_id}:{scheduled_for_ms}");
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if let Some(existing) = read_run_for_activation(&transaction, user_id, &activation_key)? {
            transaction.commit().map_err(db_error)?;
            return Ok(LoopScheduleAdmission::Existing(existing));
        }

        let schedule = read_loop_schedule(&transaction, user_id, loop_id)?
            .ok_or_else(|| "Loop schedule is unavailable.".to_string())?;
        for missed in missed.iter().take(MAX_RECORDED_MISSES) {
            record_schedule_decision(
                &transaction,
                loop_id,
                missed.occurrence_ms,
                "skipped",
                missed.reason.as_str(),
                None,
                now_ms,
            )?;
        }
        if !missed.is_empty() {
            upsert_within(
                &transaction,
                user_id,
                &schedule.organization_id,
                &NotificationWrite {
                    kind: "loops.run.missed".into(),
                    dedupe_key: format!("loops.run.missed:{loop_id}:{scheduled_for_ms}"),
                    subject_kind: "loop".into(),
                    subject_id: loop_id.into(),
                    group_key: Some(format!("loop:{loop_id}")),
                    project_id: Some(schedule.repository_id.clone()),
                    reason_code: missed.first().map(|entry| entry.reason.as_str().into()),
                    params: serde_json::json!({
                        "loopId": loop_id,
                        "loopName": &schedule.name,
                        "label": &schedule.name,
                    })
                    .to_string(),
                    item_count: missed.len().min(MAX_RECORDED_MISSES) as i64,
                    occurred_at_ms: now_ms,
                },
                now_ms,
            )?;
        }
        let skip = if schedule.state == crate::loops::schedule::ScheduleState::Paused {
            Some(LoopScheduleSkipReason::Paused)
        } else {
            live_run_skip_reason(&transaction, loop_id)?
        };
        let outcome = if let Some(reason) = skip {
            advance_schedule(
                &transaction,
                &schedule,
                scheduled_for_ms,
                next_due_at_ms,
                now_ms,
            )?;
            record_schedule_decision(
                &transaction,
                loop_id,
                Some(scheduled_for_ms),
                "skipped",
                reason.as_str(),
                None,
                now_ms,
            )?;
            LoopScheduleAdmission::Skipped(reason)
        } else {
            match admit_pursuit(
                &transaction,
                &schedule,
                &activation_key,
                scheduled_for_ms,
                now_ms,
            )? {
                Ok(run) => {
                    advance_schedule(
                        &transaction,
                        &schedule,
                        scheduled_for_ms,
                        next_due_at_ms,
                        now_ms,
                    )?;
                    record_schedule_decision(
                        &transaction,
                        loop_id,
                        Some(scheduled_for_ms),
                        "admitted",
                        "admitted",
                        Some(&run.id),
                        now_ms,
                    )?;
                    LoopScheduleAdmission::Admitted(run)
                }
                Err(reason) => {
                    advance_schedule(
                        &transaction,
                        &schedule,
                        scheduled_for_ms,
                        next_due_at_ms,
                        now_ms,
                    )?;
                    record_schedule_decision(
                        &transaction,
                        loop_id,
                        Some(scheduled_for_ms),
                        "skipped",
                        reason.as_str(),
                        None,
                        now_ms,
                    )?;
                    LoopScheduleAdmission::Skipped(reason)
                }
            }
        };
        transaction.commit().map_err(db_error)?;
        Ok(outcome)
    }

    /// Admit one stable schedule occurrence without creating a thread on its behalf.
    pub fn admit_loop(
        &self,
        user_id: &str,
        loop_id: &str,
        scheduled_for_ms: i64,
        now_ms: i64,
    ) -> Result<LoopScheduleAdmission, String> {
        let schedule = self
            .loop_schedule(user_id, loop_id)?
            .ok_or_else(|| "Loop schedule is unavailable.".to_string())?;
        let next_due_at_ms =
            next_due_after_ms(&schedule.schedule, schedule.state, scheduled_for_ms)?;
        self.admit_loop_occurrence(
            user_id,
            loop_id,
            scheduled_for_ms,
            &[],
            next_due_at_ms,
            now_ms,
        )
    }
}
