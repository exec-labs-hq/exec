use rusqlite::params;

use super::super::runs::parse_outcome;
use super::super::{db_error, Store};
use super::{OpenRunCondition, PausedCondition};
use crate::loops::failure::PauseCode;
use crate::runs::RunPhase;

/// Conditions read per page, and the most one reconcile will hold. Past the
/// cap the read fails, because a partial list must never reach a reconcile
/// that resolves what it does not mention.
const CONDITION_PAGE: i64 = 200;
const CONDITION_CAP: usize = 5_000;
const ORGANIZATION_CAP: usize = 100;

fn paused_condition(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<PausedCondition>> {
    let pursuit_id: Option<String> = row.get(8)?;
    let code: Option<String> = row.get(9)?;
    let issue: Option<String> = row.get(10)?;
    let (Some(pursuit_id), Some(code), Some(issue)) = (pursuit_id, code, issue) else {
        return Ok(None);
    };
    // A code this build does not know is shown through the legacy row instead
    // of failing the whole reconcile.
    Ok(PauseCode::parse(&code).map(|code| PausedCondition {
        pursuit_id,
        code,
        issue,
    }))
}

fn condition_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OpenRunCondition> {
    let parse_error = |error: String| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, error.into())
    };
    let phase: String = row.get(5)?;
    let outcome: Option<String> = row.get(6)?;
    Ok(OpenRunCondition {
        organization_id: row.get(0)?,
        run_id: row.get(1)?,
        loop_id: row.get(2)?,
        repository_id: row.get(3)?,
        loop_title: row.get(4)?,
        phase: RunPhase::parse(&phase).map_err(parse_error)?,
        outcome: parse_outcome(outcome).map_err(parse_error)?,
        occurred_at_ms: row.get(7)?,
        pause: paused_condition(row)?,
    })
}

impl Store {
    /// Read every unresolved Run condition owned by this user.
    pub fn open_run_conditions(&self, user_id: &str) -> Result<Vec<OpenRunCondition>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT run.organization_id,run.id,run.loop_id,run.repository_id,lp.name,
                        run.phase,run.outcome,COALESCE(run.ended_at_ms,run.updated_at_ms),
                        run.pursuit_id,run.pause_code,run.pause_summary
                 FROM runs AS run
                 JOIN loops AS lp ON lp.id=run.loop_id AND lp.user_id=run.user_id
                 JOIN repositories AS repo ON repo.id=lp.repository_id AND repo.user_id=lp.user_id AND repo.deleted_at IS NULL
                 WHERE run.user_id=?1 AND run.acknowledged_at_ms IS NULL AND lp.archived_at_ms IS NULL
                   AND (run.phase='needs_human'
                     OR (run.phase='settled' AND run.outcome IN ('failed','time_limit_exceeded')))
                   AND run.id > ?2
                 ORDER BY run.id LIMIT ?3",
            )
            .map_err(db_error)?;
        let mut all: Vec<OpenRunCondition> =
            super::close_failure_conditions::pending(&connection, user_id)?;
        let mut after = String::new();
        loop {
            let page = statement
                .query_map(params![user_id, after, CONDITION_PAGE], condition_from_row)
                .map_err(db_error)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_error)?;
            let full = page.len() as i64 == CONDITION_PAGE;
            if let Some(last) = page.last() {
                after = last.run_id.clone();
            }
            all.extend(page);
            if all.len() > CONDITION_CAP {
                return Err("Too many open Run conditions to reconcile.".to_string());
            }
            if !full {
                return Ok(all);
            }
        }
    }

    /// List every organization partition that holds this user's Loop Runs,
    /// including the local partition `""`, so an empty answer for each closes
    /// its last row. Fails past the cap instead of returning a partial list.
    pub fn run_organizations(&self, user_id: &str) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT DISTINCT organization_id FROM runs
                 WHERE user_id=?1 AND loop_id IS NOT NULL ORDER BY organization_id LIMIT ?2",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, ORGANIZATION_CAP as i64 + 1], |row| {
                row.get(0)
            })
            .map_err(db_error)?;
        let found = rows
            .collect::<rusqlite::Result<Vec<String>>>()
            .map_err(db_error)?;
        if found.len() > ORGANIZATION_CAP {
            return Err("Too many organizations to reconcile.".to_string());
        }
        Ok(found)
    }
}
