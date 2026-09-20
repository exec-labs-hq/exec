use rusqlite::{params, OptionalExtension, Row, TransactionBehavior};

use super::super::{db_error, Store};
use super::board::{read_goal, RUN_COLUMNS};
use super::{
    enqueue_goal_projection_by_id_in_transaction, enqueue_run_projection_by_id_in_transaction,
    GoalDetail, GoalRunCursor, NewRun, RunListPage, RunRecord, RunTrigger,
};
use crate::goal::{RunOutcome, RunPhase};

const RUN_PAGE_LIMIT: i64 = 200;
const CURSOR_PREFIX: &str = "v1";
const CURSOR_ID_LIMIT: usize = 128;

fn phase_name(phase: RunPhase) -> &'static str {
    match phase {
        RunPhase::Planning => "planning",
        RunPhase::Preparing => "preparing",
        RunPhase::Running => "running",
        RunPhase::NeedsHuman => "needs_human",
        RunPhase::Review => "review",
        RunPhase::Settled => "settled",
    }
}

pub(super) fn parse_phase(value: &str) -> Result<RunPhase, String> {
    match value {
        "planning" => Ok(RunPhase::Planning),
        "preparing" => Ok(RunPhase::Preparing),
        "running" => Ok(RunPhase::Running),
        "needs_human" => Ok(RunPhase::NeedsHuman),
        "review" => Ok(RunPhase::Review),
        "settled" => Ok(RunPhase::Settled),
        _ => Err("invalid Run phase".to_string()),
    }
}

pub(super) fn parse_outcome(value: Option<String>) -> Result<Option<RunOutcome>, String> {
    value
        .map(|value| match value.as_str() {
            "succeeded" => Ok(RunOutcome::Succeeded),
            "failed" => Ok(RunOutcome::Failed),
            "stopped" => Ok(RunOutcome::Stopped),
            "time_limit_exceeded" => Ok(RunOutcome::TimeLimitExceeded),
            _ => Err("invalid Run outcome".to_string()),
        })
        .transpose()
}

fn invalid_value(error: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, error.into())
}

pub(super) fn row_to_run(row: &Row<'_>, offset: usize) -> rusqlite::Result<Option<RunRecord>> {
    let id: Option<String> = row.get(offset)?;
    let Some(id) = id else {
        return Ok(None);
    };
    let trigger: String = row.get(offset + 6)?;
    let phase: String = row.get(offset + 9)?;
    let outcome: Option<String> = row.get(offset + 10)?;
    Ok(Some(RunRecord {
        id,
        goal_id: row.get(offset + 1)?,
        goal_version: row.get(offset + 21)?,
        user_id: row.get(offset + 2)?,
        organization_id: row.get(offset + 3)?,
        repository_id: row.get(offset + 4)?,
        attempt_no: row.get(offset + 5)?,
        trigger: RunTrigger::parse(&trigger).map_err(invalid_value)?,
        thread_id: row.get(offset + 7)?,
        parent_conversation_id: row.get(offset + 8)?,
        reseat_count: row.get(offset + 22)?,
        phase: parse_phase(&phase).map_err(invalid_value)?,
        outcome: parse_outcome(outcome).map_err(invalid_value)?,
        brief_snapshot: row.get(offset + 11)?,
        max_run_seconds: row.get(offset + 12)?,
        report_timestamp_ms: row.get(offset + 13)?,
        created_at_ms: row.get(offset + 14)?,
        updated_at_ms: row.get(offset + 15)?,
        version: row.get(offset + 16)?,
        scheduled_for_ms: row.get(offset + 17)?,
        deadline_at_ms: row.get(offset + 18)?,
        started_at_ms: row.get(offset + 19)?,
        ended_at_ms: row.get(offset + 20)?,
    }))
}

impl GoalRunCursor {
    pub fn encode(&self) -> String {
        format!("{CURSOR_PREFIX}:{}:{}", self.attempt_no, self.run_id)
    }

    pub fn decode(value: &str) -> Result<Self, String> {
        let invalid = || "Run cursor is malformed".to_string();
        let mut parts = value.splitn(3, ':');
        if parts.next() != Some(CURSOR_PREFIX) {
            return Err(invalid());
        }
        let attempt_no: i64 = parts
            .next()
            .ok_or_else(invalid)?
            .parse()
            .map_err(|_| invalid())?;
        let run_id = parts.next().ok_or_else(invalid)?;
        if attempt_no < 1 || run_id.is_empty() || run_id.len() > CURSOR_ID_LIMIT {
            return Err(invalid());
        }
        Ok(Self {
            attempt_no,
            run_id: run_id.to_string(),
        })
    }
}

impl Store {
    /// Add one Run to a Goal using organization and repository ids from that Goal.
    pub fn create_run(&self, request: &NewRun<'_>) -> Result<RunRecord, String> {
        if request.id.is_empty()
            || request.goal_id.is_empty()
            || request.user_id.is_empty()
            || request.thread_id.is_empty()
            || request.brief_snapshot.is_empty()
            || !(60..=2_592_000).contains(&request.max_run_seconds)
            || request.phase == RunPhase::Settled
        {
            return Err("Run input is not valid.".to_string());
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let scope: Option<(String, String, i64)> = transaction
            .query_row(
                "SELECT goal.organization_id,goal.repository_id,goal.version
                 FROM goals AS goal
                 JOIN repositories AS repository
                   ON repository.id=goal.repository_id
                  AND repository.user_id=goal.user_id
                  AND repository.deleted_at IS NULL
                 JOIN threads AS thread
                   ON thread.id=?3
                  AND thread.user_id=goal.user_id
                  AND thread.repository_id=goal.repository_id
                  AND thread.deleted_at IS NULL
                  AND thread.state='active'
                 WHERE goal.id=?1 AND goal.user_id=?2 AND goal.archived_at_ms IS NULL",
                params![request.goal_id, request.user_id, request.thread_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((organization_id, repository_id, goal_version)) = scope else {
            return Err("Goal is unavailable.".to_string());
        };
        let attempt_no: i64 = transaction
            .query_row(
                "SELECT COALESCE(MAX(attempt_no),0)+1 FROM runs WHERE goal_id=?1",
                [request.goal_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO runs(
                   id,goal_id,goal_version,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
                   parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                   report_timestamp_ms,created_at_ms,updated_at_ms
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?15)",
                params![
                    request.id,
                    request.goal_id,
                    goal_version,
                    request.user_id,
                    organization_id,
                    repository_id,
                    attempt_no,
                    request.trigger.as_str(),
                    request.thread_id,
                    request.parent_conversation_id,
                    phase_name(request.phase),
                    request.brief_snapshot,
                    request.max_run_seconds,
                    request.report_timestamp_ms,
                    request.now_ms,
                ],
            )
            .map_err(db_error)?;
        enqueue_goal_projection_by_id_in_transaction(
            &transaction,
            request.user_id,
            request.goal_id,
            request.now_ms,
        )?;
        enqueue_run_projection_by_id_in_transaction(
            &transaction,
            request.user_id,
            request.id,
            request.now_ms,
        )?;
        transaction.commit().map_err(db_error)?;
        drop(connection);
        self.run(request.user_id, request.id)?
            .ok_or_else(|| "Run was not persisted.".to_string())
    }

    pub fn run(&self, user_id: &str, run_id: &str) -> Result<Option<RunRecord>, String> {
        self.lock_connection()?
            .query_row(
                &format!(
                    "SELECT {RUN_COLUMNS}
                     FROM runs AS run
                     JOIN repositories AS repository
                       ON repository.id=run.repository_id
                      AND repository.user_id=run.user_id
                      AND repository.deleted_at IS NULL
                     WHERE run.id=?1 AND run.user_id=?2"
                ),
                params![run_id, user_id],
                |row| row_to_run(row, 0).map(|record| record.expect("selected Run exists")),
            )
            .optional()
            .map_err(db_error)
    }

    /// Read a bounded page of one Goal's Run history, newest attempt first.
    pub fn goal_runs_page(
        &self,
        user_id: &str,
        goal_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<RunListPage, String> {
        let cursor = cursor.map(GoalRunCursor::decode).transpose()?;
        let limit = limit.clamp(1, RUN_PAGE_LIMIT);
        let connection = self.lock_connection()?;
        read_goal(&connection, user_id, goal_id)?
            .ok_or_else(|| "Goal is unavailable.".to_string())?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {RUN_COLUMNS}
                 FROM runs AS run
                 WHERE run.goal_id=?1 AND run.user_id=?2
                   AND (?3 IS NULL
                     OR run.attempt_no < ?3
                     OR (run.attempt_no = ?3 AND run.id < ?4))
                 ORDER BY run.attempt_no DESC,run.id DESC
                 LIMIT ?5"
            ))
            .map_err(db_error)?;
        let mut items = statement
            .query_map(
                params![
                    goal_id,
                    user_id,
                    cursor.as_ref().map(|cursor| cursor.attempt_no),
                    cursor.as_ref().map(|cursor| cursor.run_id.as_str()),
                    limit + 1,
                ],
                |row| row_to_run(row, 0).map(|record| record.expect("selected Run exists")),
            )
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        let next_cursor = if items.len() as i64 > limit {
            items.truncate(limit as usize);
            items.last().map(|item| {
                GoalRunCursor {
                    attempt_no: item.attempt_no,
                    run_id: item.id.clone(),
                }
                .encode()
            })
        } else {
            None
        };
        Ok(RunListPage { items, next_cursor })
    }

    /// Read one Goal with an initial bounded page of its durable Run history.
    pub fn goal_detail(
        &self,
        user_id: &str,
        goal_id: &str,
        run_cursor: Option<&str>,
        run_limit: i64,
    ) -> Result<Option<GoalDetail>, String> {
        let goal = self.goal(user_id, goal_id)?;
        let Some(goal) = goal else {
            return Ok(None);
        };
        let runs = self.goal_runs_page(user_id, goal_id, run_cursor, run_limit)?;
        Ok(Some(GoalDetail { goal, runs }))
    }
}
