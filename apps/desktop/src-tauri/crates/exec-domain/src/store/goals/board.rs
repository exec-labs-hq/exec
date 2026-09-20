use rusqlite::{params, Connection, OptionalExtension, Row};

use super::super::{db_error, Store};
use super::{GoalBoardPage, GoalCard, GoalCursor, GoalOrigin, GoalPriority, GoalRecord};
use crate::goal::{GoalKey, GoalSlug, KeyPrefix};

mod board_projection;

#[cfg(test)]
#[path = "board_projection_tests.rs"]
mod board_projection_tests;

pub(super) const GOAL_COLUMNS: &str = "
  goal.id,goal.user_id,goal.organization_id,goal.repository_id,goal.slug,goal.key,
  goal.title,goal.objective,goal.origin,goal.version,goal.created_at_ms,
  goal.updated_at_ms,goal.archived_at_ms,goal.plan_id,goal.priority";
pub(super) const GOAL_COLUMN_COUNT: usize = 15;
pub(super) const GOAL_PAGE_LIMIT: i64 = 200;
const CURSOR_PREFIX: &str = "v1";
const CURSOR_ID_LIMIT: usize = 128;

pub(super) const RUN_COLUMNS: &str = "
  run.id,run.goal_id,run.user_id,run.organization_id,run.repository_id,run.attempt_no,
  run.trigger,run.thread_id,run.parent_conversation_id,run.phase,run.outcome,
  run.brief_snapshot,run.max_run_seconds,run.report_timestamp_ms,
  run.created_at_ms,run.updated_at_ms,run.version,
  run.scheduled_for_ms,run.deadline_at_ms,run.started_at_ms,run.ended_at_ms,run.goal_version,
  run.reseat_count";
pub(super) const RUN_COLUMN_COUNT: usize = 23;

fn invalid_value(index: usize, error: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(index, rusqlite::types::Type::Text, error.into())
}

fn parse_key(value: &str) -> Result<GoalKey, String> {
    let (prefix, sequence) = value
        .split_once('-')
        .ok_or_else(|| "invalid Goal key".to_string())?;
    let prefix = KeyPrefix::parse(prefix).map_err(|error| error.to_string())?;
    let sequence = sequence
        .parse::<i64>()
        .map_err(|_| "invalid Goal key".to_string())?;
    GoalKey::from_sequence(&prefix, sequence).map_err(|error| error.to_string())
}

pub(super) fn row_to_goal(row: &Row<'_>, offset: usize) -> rusqlite::Result<GoalRecord> {
    let slug_text: String = row.get(offset + 4)?;
    let key_text: String = row.get(offset + 5)?;
    let origin_text: String = row.get(offset + 8)?;
    let slug = GoalSlug::parse(&slug_text)
        .map_err(|error| invalid_value(offset + 4, error.to_string()))?;
    let key = parse_key(&key_text).map_err(|error| invalid_value(offset + 5, error))?;
    let origin =
        GoalOrigin::parse(&origin_text).map_err(|error| invalid_value(offset + 8, error))?;
    let priority_text: String = row.get(offset + 14)?;
    let priority =
        GoalPriority::parse(&priority_text).map_err(|error| invalid_value(offset + 14, error))?;
    Ok(GoalRecord {
        id: row.get(offset)?,
        user_id: row.get(offset + 1)?,
        organization_id: row.get(offset + 2)?,
        repository_id: row.get(offset + 3)?,
        slug,
        key,
        title: row.get(offset + 6)?,
        objective: row.get(offset + 7)?,
        origin,
        plan_id: row.get(offset + 13)?,
        priority,
        version: row.get(offset + 9)?,
        created_at_ms: row.get(offset + 10)?,
        updated_at_ms: row.get(offset + 11)?,
        archived_at_ms: row.get(offset + 12)?,
    })
}

impl GoalCursor {
    pub fn encode(&self) -> String {
        format!("{CURSOR_PREFIX}:{}:{}", self.updated_at_ms, self.goal_id)
    }

    pub fn decode(value: &str) -> Result<Self, String> {
        let invalid = || "Goal cursor is malformed".to_string();
        let mut parts = value.splitn(3, ':');
        if parts.next() != Some(CURSOR_PREFIX) {
            return Err(invalid());
        }
        let updated_at_ms = parts
            .next()
            .ok_or_else(invalid)?
            .parse()
            .map_err(|_| invalid())?;
        let goal_id = parts.next().ok_or_else(invalid)?;
        if goal_id.is_empty() || goal_id.len() > CURSOR_ID_LIMIT {
            return Err(invalid());
        }
        Ok(Self {
            updated_at_ms,
            goal_id: goal_id.to_string(),
        })
    }
}

pub(super) fn read_goal(
    connection: &Connection,
    user_id: &str,
    goal_id: &str,
) -> Result<Option<GoalRecord>, String> {
    let query = format!(
        "SELECT {GOAL_COLUMNS}
         FROM goals AS goal
         JOIN repositories AS repository
           ON repository.id=goal.repository_id
          AND repository.user_id=goal.user_id
          AND repository.deleted_at IS NULL
         WHERE goal.id=?1 AND goal.user_id=?2"
    );
    connection
        .query_row(&query, params![goal_id, user_id], |row| row_to_goal(row, 0))
        .optional()
        .map_err(db_error)
}

pub(super) fn require_live_repository(
    connection: &Connection,
    user_id: &str,
    repository_id: &str,
) -> Result<(), String> {
    let is_live: bool = connection
        .query_row(
            "SELECT EXISTS(
               SELECT 1 FROM repositories
               WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL
             )",
            params![repository_id, user_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if is_live {
        Ok(())
    } else {
        Err("Repository is unavailable.".to_string())
    }
}

impl Store {
    pub fn goal(&self, user_id: &str, goal_id: &str) -> Result<Option<GoalRecord>, String> {
        let connection = self.lock_connection()?;
        read_goal(&connection, user_id, goal_id)
    }

    /// Return a bounded, keyset-paginated board of active Goals.
    pub fn goal_board_page(
        &self,
        user_id: &str,
        repository_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<GoalBoardPage, String> {
        let cursor = cursor.map(GoalCursor::decode).transpose()?;
        let limit = limit.clamp(1, GOAL_PAGE_LIMIT);
        let connection = self.lock_connection()?;
        let query = format!(
            "WITH page_goals AS (
               SELECT goal.*
               FROM goals AS goal
               JOIN repositories AS repository
                 ON repository.id=goal.repository_id
                AND repository.user_id=goal.user_id
                AND repository.deleted_at IS NULL
               WHERE goal.user_id=?1
                 AND goal.repository_id=?2
                 AND goal.archived_at_ms IS NULL
                 AND (?3 IS NULL
                   OR goal.updated_at_ms < ?3
                   OR (goal.updated_at_ms = ?3 AND goal.id < ?4))
               ORDER BY goal.updated_at_ms DESC,goal.id DESC
               LIMIT ?5
             ),
             page_runs AS (
               SELECT run.*
               FROM runs AS run
               JOIN page_goals AS goal ON run.id=(
                 SELECT latest.id FROM runs AS latest
                 WHERE latest.goal_id=goal.id
                 ORDER BY latest.attempt_no DESC,latest.id DESC LIMIT 1
               )
             ),
             worker_counts AS (
               SELECT worker.run_id,COUNT(*) AS working
               FROM orchestration_workers AS worker
               JOIN orchestration_worker_attempts AS attempt
                 ON attempt.worker_id=worker.id
                AND attempt.generation=worker.current_generation
               JOIN page_runs AS run ON run.id=worker.run_id
               WHERE attempt.state IN ('admitting','running')
               GROUP BY worker.run_id
             ),
             queue_counts AS (
               SELECT run.id AS run_id,COUNT(queued.queue_id) AS queued
               FROM page_runs AS run
               LEFT JOIN orchestration_queued_requests AS queued
                 ON queued.user_id=run.user_id
                AND queued.thread_id=run.thread_id
                AND queued.parent_conversation_id=run.parent_conversation_id
               GROUP BY run.id
             ),
             board_rows AS (
               SELECT {GOAL_COLUMNS},{RUN_COLUMNS},{},
                      goal.updated_at_ms AS board_updated_at_ms,goal.id AS board_goal_id
               FROM page_goals AS goal
               JOIN repositories AS repository
                 ON repository.id=goal.repository_id
                AND repository.user_id=goal.user_id
                AND repository.deleted_at IS NULL
               LEFT JOIN page_runs AS run ON run.goal_id=goal.id
               LEFT JOIN threads AS thread
                 ON thread.id=run.thread_id
                AND thread.user_id=goal.user_id
                AND thread.repository_id=goal.repository_id
               LEFT JOIN worker_counts ON worker_counts.run_id=run.id
               LEFT JOIN queue_counts ON queue_counts.run_id=run.id
             )
             SELECT board_rows.*
             FROM repositories AS live_repository
             LEFT JOIN board_rows ON TRUE
             WHERE live_repository.id=?2
               AND live_repository.user_id=?1
               AND live_repository.deleted_at IS NULL
             ORDER BY board_rows.board_updated_at_ms DESC,board_rows.board_goal_id DESC",
            board_projection::BOARD_COLUMNS,
        );
        let mut statement = connection.prepare(&query).map_err(db_error)?;
        let rows = statement
            .query_map(
                params![
                    user_id,
                    repository_id,
                    cursor.as_ref().map(|cursor| cursor.updated_at_ms),
                    cursor.as_ref().map(|cursor| cursor.goal_id.as_str()),
                    limit + 1,
                ],
                |row| {
                    let goal_id: Option<String> = row.get(0)?;
                    goal_id
                        .map(|_| board_projection::goal_card_from_row(row))
                        .transpose()
                },
            )
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        if rows.is_empty() {
            return Err("Repository is unavailable.".to_string());
        }
        let mut items = rows.into_iter().flatten().collect::<Vec<_>>();
        let next_cursor = if items.len() as i64 > limit {
            items.truncate(limit as usize);
            items.last().map(|item| {
                GoalCursor {
                    updated_at_ms: item.goal.updated_at_ms,
                    goal_id: item.goal.id.clone(),
                }
                .encode()
            })
        } else {
            None
        };
        Ok(GoalBoardPage { items, next_cursor })
    }

    /// Return the first bounded board page for older internal callers.
    pub fn goal_board(&self, user_id: &str, repository_id: &str) -> Result<Vec<GoalCard>, String> {
        Ok(self
            .goal_board_page(user_id, repository_id, None, GOAL_PAGE_LIMIT)?
            .items)
    }
}
