//! Reading Goal rows: the shared column lists, row decoding, and the
//! owner-scoped single-Goal and live-repository lookups.

use rusqlite::{params, Connection, OptionalExtension, Row};

use super::super::{db_error, Store};
use super::GoalRecord;
use crate::goal::GoalSlug;

pub(super) const GOAL_COLUMNS: &str = "
  goal.id,goal.user_id,goal.organization_id,goal.repository_id,goal.slug,
  goal.title,goal.objective,goal.version,goal.created_at_ms,
  goal.updated_at_ms,goal.archived_at_ms";

fn invalid_value(index: usize, error: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(index, rusqlite::types::Type::Text, error.into())
}

pub(super) fn row_to_goal(row: &Row<'_>, offset: usize) -> rusqlite::Result<GoalRecord> {
    let slug_text: String = row.get(offset + 4)?;
    let slug = GoalSlug::parse(&slug_text)
        .map_err(|error| invalid_value(offset + 4, error.to_string()))?;
    Ok(GoalRecord {
        id: row.get(offset)?,
        user_id: row.get(offset + 1)?,
        organization_id: row.get(offset + 2)?,
        repository_id: row.get(offset + 3)?,
        slug,
        title: row.get(offset + 5)?,
        objective: row.get(offset + 6)?,
        version: row.get(offset + 7)?,
        created_at_ms: row.get(offset + 8)?,
        updated_at_ms: row.get(offset + 9)?,
        archived_at_ms: row.get(offset + 10)?,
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
