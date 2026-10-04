//! Reading Goal rows: the shared column lists, row decoding, and the
//! owner-scoped single-Goal and live-repository lookups.

use rusqlite::{params, Connection, OptionalExtension, Row};

use super::super::{db_error, Store};
use super::{GoalOrigin, GoalPriority, GoalRecord};
use crate::goal::{GoalKey, GoalSlug, KeyPrefix};

pub(super) const GOAL_COLUMNS: &str = "
  goal.id,goal.user_id,goal.organization_id,goal.repository_id,goal.slug,goal.key,
  goal.title,goal.objective,goal.origin,goal.version,goal.created_at_ms,
  goal.updated_at_ms,goal.archived_at_ms,goal.priority";

pub(super) const RUN_COLUMNS: &str = "
  run.id,run.goal_id,run.user_id,run.organization_id,run.repository_id,run.attempt_no,
  run.trigger,run.thread_id,run.parent_conversation_id,run.phase,run.outcome,
  run.brief_snapshot,run.max_run_seconds,run.report_timestamp_ms,
  run.created_at_ms,run.updated_at_ms,run.version,
  run.scheduled_for_ms,run.deadline_at_ms,run.started_at_ms,run.ended_at_ms,run.goal_version,
  run.reseat_count";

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
    let priority_text: String = row.get(offset + 13)?;
    let priority =
        GoalPriority::parse(&priority_text).map_err(|error| invalid_value(offset + 13, error))?;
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
        priority,
        version: row.get(offset + 9)?,
        created_at_ms: row.get(offset + 10)?,
        updated_at_ms: row.get(offset + 11)?,
        archived_at_ms: row.get(offset + 12)?,
    })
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
}
