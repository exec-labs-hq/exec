use rusqlite::{params, TransactionBehavior};

use super::super::{db_error, Store};
use super::board::read_goal;
use super::schedule::{next_due_after_ms, validate_schedule_duration};
use super::{enqueue_goal_projection_by_id_in_transaction, GoalSchedule, Schedule, ScheduleState};

const MAX_TITLE_BYTES: usize = 200;
const MAX_OBJECTIVE_BYTES: usize = 16 * 1024;

impl Store {
    /// Atomically update a scheduled Goal's content and recurrence definition.
    #[allow(clippy::too_many_arguments)]
    pub fn update_scheduled_goal_definition(
        &self,
        user_id: &str,
        goal_id: &str,
        expected_version: i64,
        title: &str,
        objective: &str,
        schedule: &Schedule,
        state: ScheduleState,
        max_run_seconds: i64,
        now_ms: i64,
    ) -> Result<GoalSchedule, String> {
        if title.trim().is_empty()
            || title.len() > MAX_TITLE_BYTES
            || objective.trim().is_empty()
            || objective.len() > MAX_OBJECTIVE_BYTES
        {
            return Err("Goal schedule input is not valid.".to_string());
        }
        validate_schedule_duration(schedule, max_run_seconds)?;
        let schedule_json = schedule.to_json().map_err(|error| error.to_string())?;
        let next_due_at_ms = next_due_after_ms(schedule, state, now_ms)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current = read_goal(&transaction, user_id, goal_id)?
            .filter(|goal| goal.archived_at_ms.is_none())
            .ok_or_else(|| "Goal is unavailable.".to_string())?;
        if current.version != expected_version {
            return Err("This Goal changed since you loaded it. Reload and try again.".to_string());
        }
        let changed = transaction
            .execute(
                "UPDATE goals SET title=?3,objective=?4,schedule_json=?5,schedule_state=?6,
                     schedule_max_run_seconds=?7,next_due_at_ms=?8,schedule_cursor_ms=NULL,
                     version=version+1,updated_at_ms=?9
                 WHERE id=?1 AND user_id=?2 AND version=?10 AND archived_at_ms IS NULL",
                params![
                    goal_id,
                    user_id,
                    title,
                    objective,
                    schedule_json,
                    state.as_str(),
                    max_run_seconds,
                    next_due_at_ms,
                    now_ms,
                    expected_version,
                ],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("This Goal changed since you loaded it. Reload and try again.".to_string());
        }
        enqueue_goal_projection_by_id_in_transaction(&transaction, user_id, goal_id, now_ms)?;
        transaction.commit().map_err(db_error)?;
        drop(connection);
        self.goal_schedule(user_id, goal_id)?
            .ok_or_else(|| "Goal schedule was not persisted.".to_string())
    }
}
