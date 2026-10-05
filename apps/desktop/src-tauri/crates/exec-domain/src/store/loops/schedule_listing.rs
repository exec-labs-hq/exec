use rusqlite::params;

use super::super::{db_error, Store};
use super::schedule::{schedule_from_row, SCHEDULE_COLUMNS};
use super::LoopDefinition;

const SCHEDULE_DEFINITION_LIMIT: i64 = 200;
const REPOSITORY_NAME_COLUMN: usize = 23;

impl Store {
    /// List the active recurrence definitions a local owner can edit.
    ///
    /// Scheduling is local, so this deliberately has no organization predicate.
    pub fn loop_schedule_definitions(&self, user_id: &str) -> Result<Vec<LoopDefinition>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {SCHEDULE_COLUMNS},repository.name
                 FROM loops AS lp
                 JOIN repositories AS repository
                   ON repository.id=lp.repository_id
                  AND repository.user_id=lp.user_id
                  AND repository.deleted_at IS NULL
                 WHERE lp.user_id=?1
                   AND lp.archived_at_ms IS NULL
                   AND lp.schedule_json IS NOT NULL
                   AND lp.schedule_state IS NOT NULL
                   AND lp.time_limit_seconds IS NOT NULL
                 ORDER BY lp.updated_at_ms DESC,lp.id ASC
                 LIMIT ?2"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, SCHEDULE_DEFINITION_LIMIT], |row| {
                let schedule = schedule_from_row(row)?;
                Ok(LoopDefinition {
                    loop_id: schedule.loop_id,
                    repository_id: schedule.repository_id,
                    repository_name: row.get(REPOSITORY_NAME_COLUMN)?,
                    name: schedule.name,
                    goal: schedule.goal,
                    schedule: schedule.schedule,
                    state: schedule.state,
                    time_limit_seconds: schedule.time_limit_seconds,
                    next_due_at_ms: schedule.next_due_at_ms,
                    version: schedule.version,
                    settings: schedule.settings,
                    plan_ref: schedule.plan_ref,
                    completed_at_ms: schedule.completed_at_ms,
                    pause: schedule.pause,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
