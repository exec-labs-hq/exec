use rusqlite::{params, OptionalExtension, Row, TransactionBehavior};

use super::super::{db_error, Store};
use super::{LoopSchedule, LoopScheduleUpdate};
use crate::loops::schedule::{from_ms, shortest_interval_seconds, to_ms, Schedule, ScheduleState};
use crate::loops::LoopSlug;

const DUE_LOOP_LIMIT: i64 = 100;
pub(super) const SCHEDULE_COLUMNS: &str = "
  lp.id,lp.user_id,lp.organization_id,lp.repository_id,lp.slug,
  lp.name,lp.goal,lp.schedule_json,lp.schedule_state,
  lp.time_limit_seconds,lp.next_due_at_ms,lp.schedule_cursor_ms,lp.version";

fn invalid_value(index: usize, error: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(index, rusqlite::types::Type::Text, error.into())
}

pub(super) fn schedule_from_row(row: &Row<'_>) -> rusqlite::Result<LoopSchedule> {
    let slug_text: String = row.get(4)?;
    let schedule_json: String = row.get(7)?;
    let state_text: String = row.get(8)?;
    let slug = LoopSlug::parse(&slug_text).map_err(|error| invalid_value(4, error.to_string()))?;
    let schedule =
        Schedule::from_json(&schedule_json).map_err(|error| invalid_value(7, error.to_string()))?;
    let state =
        ScheduleState::parse(&state_text).map_err(|error| invalid_value(8, error.to_string()))?;
    Ok(LoopSchedule {
        loop_id: row.get(0)?,
        user_id: row.get(1)?,
        organization_id: row.get(2)?,
        repository_id: row.get(3)?,
        slug,
        name: row.get(5)?,
        goal: row.get(6)?,
        schedule,
        state,
        time_limit_seconds: row.get(9)?,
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

/// Seconds kept free between the end of one pursuit and the next time, so the
/// next time always finds a free Loop.
const PURSUIT_MARGIN_SECONDS: i64 = 600;

/// A pursuit must finish inside its time limit, and the limit must leave the
/// margin before the next occurrence, measured at the smallest gap of the week.
pub(super) fn validate_schedule_duration(
    schedule: &Schedule,
    time_limit_seconds: i64,
) -> Result<(), String> {
    let resolved = schedule.resolve().map_err(|error| error.to_string())?;
    let gap = shortest_interval_seconds(resolved.weekdays, &resolved.times);
    if !(60..=2_592_000).contains(&time_limit_seconds)
        || time_limit_seconds + PURSUIT_MARGIN_SECONDS > gap
    {
        return Err("Loop schedule duration is not valid.".to_string());
    }
    Ok(())
}

impl Store {
    /// Persist one validated recurrence and reset its occurrence cursor.
    pub fn set_loop_schedule(
        &self,
        user_id: &str,
        loop_id: &str,
        update: LoopScheduleUpdate<'_>,
    ) -> Result<LoopSchedule, String> {
        validate_schedule_duration(update.schedule, update.time_limit_seconds)?;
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
                "SELECT lp.version,lp.goal
                 FROM loops AS lp
                 JOIN repositories AS repository
                   ON repository.id=lp.repository_id
                  AND repository.user_id=lp.user_id
                  AND repository.deleted_at IS NULL
                 WHERE lp.id=?1 AND lp.user_id=?2 AND lp.archived_at_ms IS NULL",
                params![loop_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((version, objective)) = current else {
            return Err("Loop is unavailable.".to_string());
        };
        if version != update.expected_version {
            return Err("This Loop changed since you loaded it. Reload and try again.".to_string());
        }
        if objective.trim().is_empty() {
            return Err("A scheduled Loop needs an objective.".to_string());
        }
        let changed = transaction
            .execute(
                "UPDATE loops
                 SET schedule_json=?3,schedule_state=?4,next_due_at_ms=?5,
                     time_limit_seconds=?6,schedule_cursor_ms=NULL,
                     version=version+1,updated_at_ms=?7
                 WHERE id=?1 AND user_id=?2 AND version=?8 AND archived_at_ms IS NULL",
                params![
                    loop_id,
                    user_id,
                    schedule_json,
                    update.state.as_str(),
                    next_due_at_ms,
                    update.time_limit_seconds,
                    update.now_ms,
                    update.expected_version,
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

    /// Read one active Loop recurrence if one is configured.
    pub fn loop_schedule(
        &self,
        user_id: &str,
        loop_id: &str,
    ) -> Result<Option<LoopSchedule>, String> {
        self.lock_connection()?
            .query_row(
                &format!(
                    "SELECT {SCHEDULE_COLUMNS}
                     FROM loops AS lp
                     JOIN repositories AS repository
                       ON repository.id=lp.repository_id
                      AND repository.user_id=lp.user_id
                      AND repository.deleted_at IS NULL
                     WHERE lp.id=?1 AND lp.user_id=?2 AND lp.archived_at_ms IS NULL
                       AND lp.schedule_json IS NOT NULL AND lp.schedule_state IS NOT NULL"
                ),
                params![loop_id, user_id],
                schedule_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// List due enabled Loop schedules in stable due-time order.
    pub fn due_loops(
        &self,
        user_id: &str,
        now_ms: i64,
        limit: i64,
    ) -> Result<Vec<LoopSchedule>, String> {
        let limit = limit.clamp(1, DUE_LOOP_LIMIT);
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {SCHEDULE_COLUMNS}
                 FROM loops AS lp
                 JOIN repositories AS repository
                   ON repository.id=lp.repository_id
                  AND repository.user_id=lp.user_id
                  AND repository.deleted_at IS NULL
                 WHERE lp.user_id=?1 AND lp.archived_at_ms IS NULL
                   AND lp.schedule_state='enabled' AND lp.schedule_json IS NOT NULL
                   AND (lp.next_due_at_ms IS NULL OR lp.next_due_at_ms<=?2)
                 ORDER BY (lp.next_due_at_ms IS NULL) DESC,lp.next_due_at_ms ASC,lp.id ASC
                 LIMIT ?3"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, now_ms, limit], schedule_from_row)
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
