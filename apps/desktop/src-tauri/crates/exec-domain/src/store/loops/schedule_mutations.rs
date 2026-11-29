use rusqlite::{params, TransactionBehavior};

use super::super::{db_error, Store};
use super::loop_rows::read_loop;
use super::schedule::{next_due_after_ms, validate_schedule_duration};
use super::{LoopSchedule, Schedule, ScheduleState};
use crate::loops::settings::LoopSettings;

const MAX_TITLE_BYTES: usize = 200;
const MAX_OBJECTIVE_BYTES: usize = 16 * 1024;

impl Store {
    /// Atomically update a scheduled Loop's content and recurrence definition.
    #[allow(clippy::too_many_arguments)]
    pub fn update_loop_definition(
        &self,
        user_id: &str,
        loop_id: &str,
        expected_version: i64,
        title: &str,
        objective: &str,
        schedule: &Schedule,
        state: ScheduleState,
        max_run_seconds: i64,
        settings: &LoopSettings,
        now_ms: i64,
    ) -> Result<LoopSchedule, String> {
        if title.trim().is_empty()
            || title.len() > MAX_TITLE_BYTES
            || objective.trim().is_empty()
            || objective.len() > MAX_OBJECTIVE_BYTES
        {
            return Err("Loop schedule input is not valid.".to_string());
        }
        validate_schedule_duration(schedule, max_run_seconds)?;
        let settings = settings.normalized();
        settings.validate().map_err(str::to_string)?;
        let schedule_json = schedule.to_json().map_err(|error| error.to_string())?;
        let next_due_at_ms = next_due_after_ms(schedule, state, now_ms)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current = read_loop(&transaction, user_id, loop_id)?
            .filter(|goal| goal.archived_at_ms.is_none())
            .ok_or_else(|| "Loop is unavailable.".to_string())?;
        if current.version != expected_version {
            return Err("This Loop changed since you loaded it. Reload and try again.".to_string());
        }
        let changed = transaction
            .execute(
                "UPDATE loops SET name=?3,goal=?4,schedule_json=?5,schedule_state=?6,
                     time_limit_seconds=?7,next_due_at_ms=?8,schedule_cursor_ms=NULL,
                     harness_id=?11,model_id=?12,effort=?13,plan_policy=?14,delete_workspace_on_achieved=?15,
                     isolation_mode=?16,sandbox_profile=?17,
                     pause_source=CASE WHEN ?6='paused' THEN COALESCE(pause_source,'user') END,
                     pause_reason=CASE WHEN ?6='paused' THEN pause_reason END,
                     paused_pursuit_id=CASE WHEN ?6='paused' THEN paused_pursuit_id END,
                     version=version+1,updated_at_ms=?9
                 WHERE id=?1 AND user_id=?2 AND version=?10 AND archived_at_ms IS NULL",
                params![
                    loop_id,
                    user_id,
                    title,
                    objective,
                    schedule_json,
                    state.as_str(),
                    max_run_seconds,
                    next_due_at_ms,
                    now_ms,
                    expected_version,
                    settings.harness_id,
                    settings.model_id,
                    settings.effort,
                    settings.plan_policy.as_str(),
                    i64::from(settings.delete_workspace_on_achieved),
                    settings.isolation_mode.as_str(),
                    settings.sandbox_profile,
                ],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("This Loop changed since you loaded it. Reload and try again.".to_string());
        }
        transaction.commit().map_err(db_error)?;
        drop(connection);
        self.loop_schedule(user_id, loop_id)?
            .ok_or_else(|| "Loop schedule was not persisted.".to_string())
    }
}
