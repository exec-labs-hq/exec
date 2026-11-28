use rusqlite::params;

use super::super::{db_error, Store};
use super::schedule::{settings_from_row, SCHEDULE_COLUMNS};
use super::LoopDefinition;
use crate::loops::schedule::{Schedule, ScheduleState};
use crate::loops::settings::{PauseSource, SchedulePause};

const SCHEDULE_DEFINITION_LIMIT: i64 = 200;
const REPOSITORY_NAME_COLUMN: usize = 22;

impl Store {
    /// List the active recurrence definitions a local owner can edit.
    ///
    pub fn loop_schedule_definitions(&self, user_id: &str) -> Result<Vec<LoopDefinition>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {SCHEDULE_COLUMNS},repository.name,
                 (SELECT id FROM runs WHERE loop_id=lp.id AND user_id=lp.user_id ORDER BY attempt_no DESC LIMIT 1),
                 (SELECT phase FROM runs WHERE loop_id=lp.id AND user_id=lp.user_id ORDER BY attempt_no DESC LIMIT 1),
                 COALESCE((SELECT pause_code IS NOT NULL FROM runs WHERE loop_id=lp.id AND user_id=lp.user_id ORDER BY attempt_no DESC LIMIT 1),0),
                 (SELECT verdict FROM runs WHERE loop_id=lp.id AND user_id=lp.user_id ORDER BY attempt_no DESC LIMIT 1)
                 FROM loops AS lp
                 JOIN repositories AS repository
                   ON repository.id=lp.repository_id
                  AND repository.user_id=lp.user_id
                  AND repository.deleted_at IS NULL
                 WHERE lp.user_id=?1
                   AND lp.archived_at_ms IS NULL
                 ORDER BY lp.updated_at_ms DESC,lp.id ASC"
            ))
            .map_err(db_error)?;
        let mut rows = statement.query(params![user_id]).map_err(db_error)?;
        let cap = SCHEDULE_DEFINITION_LIMIT as usize;
        let mut definitions = Vec::new();
        while definitions.len() < cap {
            let Some(row) = rows.next().map_err(db_error)? else {
                break;
            };
            match definition_from_row(row) {
                Ok(definition) => definitions.push(definition),
                Err(_error) => {
                    tracing::warn!(target: "loops", "skipping unreadable Loop definition row")
                }
            }
        }
        Ok(definitions)
    }
}

fn definition_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<LoopDefinition> {
    let raw: Option<String> = row.get(6)?;
    let schedule = raw
        .map(|raw| {
            Schedule::from_json(&raw).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    6,
                    rusqlite::types::Type::Text,
                    error.to_string().into(),
                )
            })
        })
        .transpose()?;
    let state: Option<String> = row.get(7)?;
    let source: Option<String> = row.get(19)?;
    let pause = source
        .and_then(|s| PauseSource::parse(&s))
        .map(|source| -> rusqlite::Result<SchedulePause> {
            Ok(SchedulePause {
                source,
                reason: row.get(20)?,
                pursuit_id: row.get(21)?,
            })
        })
        .transpose()?;
    Ok(LoopDefinition {
        loop_id: row.get(0)?,
        repository_id: row.get(2)?,
        repository_name: row.get(REPOSITORY_NAME_COLUMN)?,
        name: row.get(4)?,
        goal: row.get(5)?,
        schedule,
        state: state
            .and_then(|s| ScheduleState::parse(&s).ok())
            .unwrap_or(ScheduleState::Enabled),
        time_limit_seconds: row.get::<_, Option<i64>>(8)?.unwrap_or(7200),
        next_due_at_ms: row.get(9)?,
        version: row.get(11)?,
        settings: settings_from_row(row, 12)?,
        plan_ref: row.get(17)?,
        completed_at_ms: row.get(18)?,
        pause,
        latest_run_id: row.get(23)?,
        latest_run_phase: row.get(24)?,
        latest_run_needs_human: row.get(25)?,
        latest_run_verdict: row.get(26)?,
    })
}
