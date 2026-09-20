use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};
use super::board::{read_goal, GOAL_COLUMN_COUNT};
use super::runs::row_to_run;
use super::schedule::schedule_from_row;
use super::{GoalRecord, GoalSchedule, RunRecord};

const RUN_HISTORY_LIMIT: i64 = 200;

#[derive(Debug, Clone)]
pub struct GoalScheduleDecision {
    pub decided_at_ms: i64,
    pub occurrence_ms: Option<i64>,
    pub decision: String,
    pub reason_code: String,
}

#[derive(Debug, Clone)]
pub struct GoalProjection {
    pub goal: GoalRecord,
    pub repository_name: String,
    pub schedule: Option<GoalSchedule>,
    pub latest_run: Option<RunRecord>,
    pub latest_schedule_decision: Option<GoalScheduleDecision>,
}

#[derive(Debug, Clone)]
pub struct RunCreatedCursor {
    pub created_at_ms: i64,
    pub run_id: String,
}

#[derive(Debug, Clone)]
pub struct RunOpenLocation {
    pub run_id: String,
    pub thread_id: Option<String>,
    pub report_available: bool,
}

#[derive(Debug, Clone)]
pub struct RunReportSources {
    pub worktree_path: Option<String>,
    pub repository_path: Option<String>,
    pub relative_path: String,
    pub commit_sha: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct RunQueueDepths {
    pub waiting: i64,
    pub executing: i64,
    pub oldest_waiting_at_ms: Option<i64>,
}

fn decision_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GoalScheduleDecision> {
    Ok(GoalScheduleDecision {
        decided_at_ms: row.get(0)?,
        occurrence_ms: row.get(1)?,
        decision: row.get(2)?,
        reason_code: row.get(3)?,
    })
}

pub(super) fn schedule_from_parts(
    goal: &GoalRecord,
    schedule_json: Option<String>,
    schedule_state: Option<String>,
    max_run_seconds: Option<i64>,
    next_due_at_ms: Option<i64>,
    schedule_cursor_ms: Option<i64>,
) -> rusqlite::Result<Option<GoalSchedule>> {
    match (schedule_json, schedule_state, max_run_seconds) {
        (None, None, None) => Ok(None),
        (Some(schedule_json), Some(schedule_state), Some(max_run_seconds)) => {
            let schedule =
                crate::goal::schedule::Schedule::from_json(&schedule_json).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        GOAL_COLUMN_COUNT + 1,
                        rusqlite::types::Type::Text,
                        error.into(),
                    )
                })?;
            let state =
                crate::goal::schedule::ScheduleState::parse(&schedule_state).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        GOAL_COLUMN_COUNT + 2,
                        rusqlite::types::Type::Text,
                        error.into(),
                    )
                })?;
            Ok(Some(GoalSchedule {
                goal_id: goal.id.clone(),
                user_id: goal.user_id.clone(),
                organization_id: goal.organization_id.clone(),
                repository_id: goal.repository_id.clone(),
                slug: goal.slug.clone(),
                title: goal.title.clone(),
                objective: goal.objective.clone(),
                schedule,
                state,
                max_run_seconds,
                next_due_at_ms,
                schedule_cursor_ms,
                version: goal.version,
            }))
        }
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

fn latest_decision(
    connection: &rusqlite::Connection,
    goal_id: &str,
) -> Result<Option<GoalScheduleDecision>, String> {
    connection
        .query_row(
            "SELECT decided_at_ms,occurrence_ms,decision,reason_code
             FROM goal_schedule_decisions WHERE goal_id=?1
             ORDER BY decided_at_ms DESC,id DESC LIMIT 1",
            [goal_id],
            decision_from_row,
        )
        .optional()
        .map_err(db_error)
}

impl Store {
    pub fn goal_organization(
        &self,
        user_id: &str,
        goal_id: &str,
    ) -> Result<Option<String>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT organization_id FROM goals
                 WHERE id=?1 AND user_id=?2 AND archived_at_ms IS NULL",
                params![goal_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    pub fn goal_run_organization(
        &self,
        user_id: &str,
        run_id: &str,
    ) -> Result<Option<String>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT organization_id FROM runs WHERE id=?1 AND user_id=?2",
                params![run_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    pub fn goal_projection(
        &self,
        user_id: &str,
        goal_id: &str,
    ) -> Result<Option<GoalProjection>, String> {
        let connection = self.lock_connection()?;
        let Some(goal) = read_goal(&connection, user_id, goal_id)? else {
            return Ok(None);
        };
        if goal.archived_at_ms.is_some() {
            return Ok(None);
        }
        let repository_name: String = connection
            .query_row(
                "SELECT name FROM repositories WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![&goal.repository_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .ok_or_else(|| "Repository is unavailable.".to_string())?;
        let schedule = connection
            .query_row(
                &format!(
                    "SELECT {} FROM goals AS goal
                     WHERE goal.id=?1 AND goal.user_id=?2 AND goal.archived_at_ms IS NULL
                       AND goal.schedule_json IS NOT NULL AND goal.schedule_state IS NOT NULL",
                    super::schedule::SCHEDULE_COLUMNS
                ),
                params![goal_id, user_id],
                schedule_from_row,
            )
            .optional()
            .map_err(db_error)?;
        let latest_run = connection
            .query_row(
                &format!(
                    "SELECT {} FROM runs AS run WHERE run.goal_id=?1 AND run.user_id=?2
                     ORDER BY run.attempt_no DESC,run.id DESC LIMIT 1",
                    super::board::RUN_COLUMNS
                ),
                params![goal_id, user_id],
                |row| row_to_run(row, 0).map(|run| run.expect("selected Run exists")),
            )
            .optional()
            .map_err(db_error)?;
        Ok(Some(GoalProjection {
            goal,
            repository_name,
            schedule,
            latest_run,
            latest_schedule_decision: latest_decision(&connection, goal_id)?,
        }))
    }

    pub fn runs_by_created(
        &self,
        user_id: &str,
        goal_id: &str,
        cursor: Option<&RunCreatedCursor>,
        limit: i64,
    ) -> Result<Vec<RunRecord>, String> {
        let limit = limit.clamp(1, RUN_HISTORY_LIMIT);
        let connection = self.lock_connection()?;
        read_goal(&connection, user_id, goal_id)?
            .ok_or_else(|| "Goal is unavailable.".to_string())?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {} FROM runs AS run WHERE run.goal_id=?1 AND run.user_id=?2
                 AND (?3 IS NULL OR (run.created_at_ms,run.id)<(?3,?4))
                 ORDER BY run.created_at_ms DESC,run.id DESC LIMIT ?5",
                super::board::RUN_COLUMNS
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![
                    goal_id,
                    user_id,
                    cursor.map(|cursor| cursor.created_at_ms),
                    cursor.map(|cursor| cursor.run_id.as_str()),
                    limit,
                ],
                |row| row_to_run(row, 0).map(|run| run.expect("selected Run exists")),
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
