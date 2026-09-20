use rusqlite::params;

use super::super::{db_error, Store};
use super::schedule::{schedule_from_row, SCHEDULE_COLUMNS};
use super::GoalScheduleDefinition;

const SCHEDULE_DEFINITION_LIMIT: i64 = 200;
const REPOSITORY_NAME_COLUMN: usize = 13;

impl Store {
    /// List the active recurrence definitions a local owner can edit.
    ///
    /// This deliberately has no organization predicate. Local scheduling must
    /// remain available before cloud ownership has been projected.
    pub fn goal_schedule_definitions(
        &self,
        user_id: &str,
    ) -> Result<Vec<GoalScheduleDefinition>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {SCHEDULE_COLUMNS},repository.name
                 FROM goals AS goal
                 JOIN repositories AS repository
                   ON repository.id=goal.repository_id
                  AND repository.user_id=goal.user_id
                  AND repository.deleted_at IS NULL
                 WHERE goal.user_id=?1
                   AND goal.archived_at_ms IS NULL
                   AND goal.schedule_json IS NOT NULL
                   AND goal.schedule_state IS NOT NULL
                   AND goal.schedule_max_run_seconds IS NOT NULL
                 ORDER BY goal.updated_at_ms DESC,goal.id ASC
                 LIMIT ?2"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, SCHEDULE_DEFINITION_LIMIT], |row| {
                let schedule = schedule_from_row(row)?;
                Ok(GoalScheduleDefinition {
                    goal_id: schedule.goal_id,
                    repository_id: schedule.repository_id,
                    repository_name: row.get(REPOSITORY_NAME_COLUMN)?,
                    title: schedule.title,
                    objective: schedule.objective,
                    schedule: schedule.schedule,
                    state: schedule.state,
                    max_run_seconds: schedule.max_run_seconds,
                    next_due_at_ms: schedule.next_due_at_ms,
                    version: schedule.version,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
