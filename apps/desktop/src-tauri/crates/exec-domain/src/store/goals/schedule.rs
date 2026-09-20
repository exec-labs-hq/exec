use rusqlite::{params, OptionalExtension, Row, TransactionBehavior};

use super::super::{db_error, Store};
use super::{
    enqueue_goal_projection_by_id_in_transaction, GoalRecord, GoalSchedule, GoalScheduleUpdate,
};
use crate::goal::schedule::{from_ms, shortest_interval_seconds, to_ms, Schedule, ScheduleState};
use crate::goal::GoalSlug;

const DUE_GOAL_LIMIT: i64 = 100;
pub(super) const SCHEDULE_COLUMNS: &str = "
  goal.id,goal.user_id,goal.organization_id,goal.repository_id,goal.slug,
  goal.title,goal.objective,goal.schedule_json,goal.schedule_state,
  goal.schedule_max_run_seconds,goal.next_due_at_ms,goal.schedule_cursor_ms,goal.version";

fn invalid_value(index: usize, error: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(index, rusqlite::types::Type::Text, error.into())
}

pub(super) fn schedule_from_row(row: &Row<'_>) -> rusqlite::Result<GoalSchedule> {
    let slug_text: String = row.get(4)?;
    let schedule_json: String = row.get(7)?;
    let state_text: String = row.get(8)?;
    let slug = GoalSlug::parse(&slug_text).map_err(|error| invalid_value(4, error.to_string()))?;
    let schedule =
        Schedule::from_json(&schedule_json).map_err(|error| invalid_value(7, error.to_string()))?;
    let state =
        ScheduleState::parse(&state_text).map_err(|error| invalid_value(8, error.to_string()))?;
    Ok(GoalSchedule {
        goal_id: row.get(0)?,
        user_id: row.get(1)?,
        organization_id: row.get(2)?,
        repository_id: row.get(3)?,
        slug,
        title: row.get(5)?,
        objective: row.get(6)?,
        schedule,
        state,
        max_run_seconds: row.get(9)?,
        next_due_at_ms: row.get(10)?,
        schedule_cursor_ms: row.get(11)?,
        version: row.get(12)?,
    })
}

pub(super) fn next_due_after_ms(
    schedule: &Schedule,
    state: ScheduleState,
    after_ms: i64,
) -> Result<Option<i64>, String> {
    if state == ScheduleState::Paused {
        return Ok(None);
    }
    let after = from_ms(after_ms).ok_or_else(|| "Schedule clock is invalid.".to_string())?;
    schedule
        .resolve()
        .map_err(|error| error.to_string())?
        .next_after(after)
        .map(to_ms)
        .map(Some)
        .ok_or_else(|| "Schedule has no future occurrence.".to_string())
}

pub(super) fn validate_schedule_duration(
    schedule: &Schedule,
    max_run_seconds: i64,
) -> Result<(), String> {
    let shortest_interval_seconds = shortest_interval_seconds(schedule.weekdays);
    if !(60..=2_592_000).contains(&max_run_seconds) || max_run_seconds >= shortest_interval_seconds
    {
        return Err("Goal schedule duration is not valid.".to_string());
    }
    Ok(())
}

impl Store {
    /// Persist one validated recurrence and reset its occurrence cursor.
    pub fn set_goal_schedule(
        &self,
        user_id: &str,
        goal_id: &str,
        update: GoalScheduleUpdate<'_>,
    ) -> Result<GoalSchedule, String> {
        validate_schedule_duration(update.schedule, update.max_run_seconds)?;
        let schedule_json = update
            .schedule
            .to_json()
            .map_err(|error| error.to_string())?;
        let next_due_at_ms = next_due_after_ms(update.schedule, update.state, update.now_ms)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current: Option<(i64, String)> = transaction
            .query_row(
                "SELECT goal.version,goal.objective
                 FROM goals AS goal
                 JOIN repositories AS repository
                   ON repository.id=goal.repository_id
                  AND repository.user_id=goal.user_id
                  AND repository.deleted_at IS NULL
                 WHERE goal.id=?1 AND goal.user_id=?2 AND goal.archived_at_ms IS NULL",
                params![goal_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((version, objective)) = current else {
            return Err("Goal is unavailable.".to_string());
        };
        if version != update.expected_version {
            return Err("This Goal changed since you loaded it. Reload and try again.".to_string());
        }
        if objective.trim().is_empty() {
            return Err("A scheduled Goal needs an objective.".to_string());
        }
        let changed = transaction
            .execute(
                "UPDATE goals
                 SET schedule_json=?3,schedule_state=?4,next_due_at_ms=?5,
                     schedule_max_run_seconds=?6,schedule_cursor_ms=NULL,
                     version=version+1,updated_at_ms=?7
                 WHERE id=?1 AND user_id=?2 AND version=?8 AND archived_at_ms IS NULL",
                params![
                    goal_id,
                    user_id,
                    schedule_json,
                    update.state.as_str(),
                    next_due_at_ms,
                    update.max_run_seconds,
                    update.now_ms,
                    update.expected_version,
                ],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("This Goal changed since you loaded it. Reload and try again.".to_string());
        }
        enqueue_goal_projection_by_id_in_transaction(
            &transaction,
            user_id,
            goal_id,
            update.now_ms,
        )?;
        transaction.commit().map_err(db_error)?;
        drop(connection);
        self.goal_schedule(user_id, goal_id)?
            .ok_or_else(|| "Goal schedule was not persisted.".to_string())
    }

    /// Remove a recurrence and every cursor derived from it.
    pub fn clear_goal_schedule(
        &self,
        user_id: &str,
        goal_id: &str,
        expected_version: i64,
        now_ms: i64,
    ) -> Result<GoalRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current: Option<(i64, Option<String>)> = transaction
            .query_row(
                "SELECT goal.version,goal.schedule_json
                 FROM goals AS goal
                 JOIN repositories AS repository
                   ON repository.id=goal.repository_id
                  AND repository.user_id=goal.user_id
                  AND repository.deleted_at IS NULL
                 WHERE goal.id=?1 AND goal.user_id=?2 AND goal.archived_at_ms IS NULL",
                params![goal_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((version, schedule_json)) = current else {
            return Err("Goal is unavailable.".to_string());
        };
        if version != expected_version {
            return Err("This Goal changed since you loaded it. Reload and try again.".to_string());
        }
        if schedule_json.is_none() {
            return Err("Goal has no schedule.".to_string());
        }
        let changed = transaction
            .execute(
                "UPDATE goals
                 SET schedule_json=NULL,schedule_state=NULL,next_due_at_ms=NULL,
                     schedule_max_run_seconds=NULL,schedule_cursor_ms=NULL,
                     version=version+1,updated_at_ms=?3
                 WHERE id=?1 AND user_id=?2 AND version=?4 AND archived_at_ms IS NULL",
                params![goal_id, user_id, now_ms, expected_version],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("This Goal changed since you loaded it. Reload and try again.".to_string());
        }
        enqueue_goal_projection_by_id_in_transaction(&transaction, user_id, goal_id, now_ms)?;
        transaction.commit().map_err(db_error)?;
        drop(connection);
        self.goal(user_id, goal_id)?
            .ok_or_else(|| "Goal was not persisted.".to_string())
    }

    /// Read one active Goal recurrence if one is configured.
    pub fn goal_schedule(
        &self,
        user_id: &str,
        goal_id: &str,
    ) -> Result<Option<GoalSchedule>, String> {
        self.lock_connection()?
            .query_row(
                &format!(
                    "SELECT {SCHEDULE_COLUMNS}
                     FROM goals AS goal
                     JOIN repositories AS repository
                       ON repository.id=goal.repository_id
                      AND repository.user_id=goal.user_id
                      AND repository.deleted_at IS NULL
                     WHERE goal.id=?1 AND goal.user_id=?2 AND goal.archived_at_ms IS NULL
                       AND goal.schedule_json IS NOT NULL AND goal.schedule_state IS NOT NULL"
                ),
                params![goal_id, user_id],
                schedule_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// List due enabled Goal schedules in stable due-time order.
    pub fn due_scheduled_goals(
        &self,
        user_id: &str,
        now_ms: i64,
        limit: i64,
    ) -> Result<Vec<GoalSchedule>, String> {
        let limit = limit.clamp(1, DUE_GOAL_LIMIT);
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {SCHEDULE_COLUMNS}
                 FROM goals AS goal
                 JOIN repositories AS repository
                   ON repository.id=goal.repository_id
                  AND repository.user_id=goal.user_id
                  AND repository.deleted_at IS NULL
                 WHERE goal.user_id=?1 AND goal.archived_at_ms IS NULL
                   AND goal.schedule_state='enabled' AND goal.schedule_json IS NOT NULL
                   AND (goal.next_due_at_ms IS NULL OR goal.next_due_at_ms<=?2)
                 ORDER BY (goal.next_due_at_ms IS NULL) DESC,goal.next_due_at_ms ASC,goal.id ASC
                 LIMIT ?3"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, now_ms, limit], schedule_from_row)
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
