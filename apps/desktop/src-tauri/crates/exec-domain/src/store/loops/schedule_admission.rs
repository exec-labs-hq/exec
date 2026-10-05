use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::runs::row_to_run;
use super::super::{db_error, Store};
use super::schedule::{next_due_after_ms, schedule_from_row, SCHEDULE_COLUMNS};
use super::schedule_decisions::{
    live_run_skip_reason, record_schedule_decision, MAX_RECORDED_MISSES,
};
use super::{LoopSchedule, LoopScheduleAdmission, LoopScheduleSkipReason, MissedLoopOccurrence};
use crate::store::runs::{RunRecord, RunTrigger};

fn read_run_for_activation(
    transaction: &rusqlite::Transaction<'_>,
    user_id: &str,
    activation_key: &str,
) -> Result<Option<RunRecord>, String> {
    transaction
        .query_row(
            "SELECT id,loop_id,user_id,organization_id,repository_id,attempt_no,
                    trigger,thread_id,parent_conversation_id,phase,outcome,
                    brief_snapshot,max_run_seconds,report_timestamp_ms,
                    created_at_ms,updated_at_ms,version,
                    scheduled_for_ms,deadline_at_ms,started_at_ms,ended_at_ms,loop_version,reseat_count
             FROM runs WHERE activation_key=?1 AND user_id=?2",
            params![activation_key, user_id],
            |row| row_to_run(row, 0).map(|run| run.expect("selected Run exists")),
        )
        .optional()
        .map_err(db_error)
}

fn read_loop_schedule(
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

fn active_repository_thread_id(
    transaction: &rusqlite::Transaction<'_>,
    schedule: &LoopSchedule,
) -> Result<Option<String>, String> {
    transaction
        .query_row(
            "SELECT id FROM threads
             WHERE user_id=?1 AND repository_id=?2 AND kind='repository'
               AND state='active' AND deleted_at IS NULL
             ORDER BY last_active DESC,id ASC LIMIT 1",
            params![&schedule.user_id, &schedule.repository_id],
            |row| row.get(0),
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

fn admit_run(
    transaction: &rusqlite::Transaction<'_>,
    schedule: &LoopSchedule,
    thread_id: &str,
    activation_key: &str,
    scheduled_for_ms: i64,
    now_ms: i64,
) -> Result<RunRecord, String> {
    let attempt_no: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(attempt_no),0)+1 FROM runs WHERE loop_id=?1",
            [&schedule.loop_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let run_id = format!("run_{}", uuid::Uuid::new_v4());
    transaction
        .execute(
            "INSERT INTO runs(
               id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
               activation_key,scheduled_for_ms,thread_id,parent_conversation_id,phase,
               brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,NULL,?12,?13,?14,?15,?15,?15)",
            params![
                &run_id,
                &schedule.loop_id,
                schedule.version,
                &schedule.user_id,
                &schedule.organization_id,
                &schedule.repository_id,
                attempt_no,
                RunTrigger::Schedule.as_str(),
                activation_key,
                scheduled_for_ms,
                thread_id,
                "queued",
                &schedule.goal,
                schedule.time_limit_seconds,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "INSERT INTO run_jobs(
               run_id,state,attempt,fence,not_before_ms,created_at_ms,updated_at_ms
             ) VALUES(?1,'queued',0,0,?2,?2,?2)",
            params![&run_id, now_ms],
        )
        .map_err(db_error)?;
    read_run_for_activation(transaction, &schedule.user_id, activation_key)?
        .ok_or_else(|| "Scheduled Run was not persisted.".to_string())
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
        } else if let Some(thread_id) = active_repository_thread_id(&transaction, &schedule)? {
            let run = admit_run(
                &transaction,
                &schedule,
                &thread_id,
                &activation_key,
                scheduled_for_ms,
                now_ms,
            )?;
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
        } else {
            let reason = LoopScheduleSkipReason::NoActiveRepositoryThread;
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
