use rusqlite::params;

use super::super::{db_error, Store};
use super::schedule::{settings_from_row, SCHEDULE_COLUMNS};
use super::LoopDefinition;
use crate::loops::schedule::{Schedule, ScheduleState};
use crate::loops::settings::{PauseSource, SchedulePause};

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
                 ORDER BY lp.updated_at_ms DESC,lp.id ASC
                 LIMIT ?2"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, SCHEDULE_DEFINITION_LIMIT], |row| {
                let raw: Option<String> = row.get(7)?;
                let schedule = raw
                    .map(|raw| {
                        Schedule::from_json(&raw).map_err(|error| {
                            rusqlite::Error::FromSqlConversionFailure(
                                7,
                                rusqlite::types::Type::Text,
                                error.to_string().into(),
                            )
                        })
                    })
                    .transpose()?;
                let state: Option<String> = row.get(8)?;
                let source: Option<String> = row.get(20)?;
                let pause = source
                    .and_then(|s| PauseSource::parse(&s))
                    .map(|source| -> rusqlite::Result<SchedulePause> {
                        Ok(SchedulePause {
                            source,
                            reason: row.get(21)?,
                            pursuit_id: row.get(22)?,
                        })
                    })
                    .transpose()?;
                Ok(LoopDefinition {
                    loop_id: row.get(0)?,
                    repository_id: row.get(3)?,
                    repository_name: row.get(REPOSITORY_NAME_COLUMN)?,
                    name: row.get(5)?,
                    goal: row.get(6)?,
                    schedule,
                    state: state
                        .and_then(|s| ScheduleState::parse(&s).ok())
                        .unwrap_or(ScheduleState::Enabled),
                    time_limit_seconds: row.get::<_, Option<i64>>(9)?.unwrap_or(7200),
                    next_due_at_ms: row.get(10)?,
                    version: row.get(12)?,
                    settings: settings_from_row(row, 13)?,
                    plan_ref: row.get(18)?,
                    completed_at_ms: row.get(19)?,
                    pause,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
