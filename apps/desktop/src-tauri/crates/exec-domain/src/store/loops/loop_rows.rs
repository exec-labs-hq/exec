//! Reading Loop rows: the shared column lists, row decoding, and the
//! owner-scoped single-Loop and live-repository lookups.

use rusqlite::{params, Connection, OptionalExtension, Row};

use super::super::{db_error, Store};
use super::LoopRecord;
use crate::loops::settings::{IsolationMode, DEFAULT_SANDBOX_PROFILE};
use crate::loops::LoopSlug;

pub(super) const LOOP_COLUMNS: &str = "
  lp.id,lp.user_id,lp.organization_id,lp.repository_id,lp.slug,
  lp.name,lp.goal,lp.version,lp.created_at_ms,
  lp.updated_at_ms,lp.archived_at_ms,lp.isolation_mode,lp.sandbox_profile";

fn invalid_value(index: usize, error: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(index, rusqlite::types::Type::Text, error.into())
}

pub(super) fn row_to_loop(row: &Row<'_>, offset: usize) -> rusqlite::Result<LoopRecord> {
    let slug_text: String = row.get(offset + 4)?;
    let slug = LoopSlug::parse(&slug_text)
        .map_err(|error| invalid_value(offset + 4, error.to_string()))?;
    let mode_text: String = row.get(offset + 11)?;
    let isolation_mode = IsolationMode::parse(&mode_text)
        .ok_or_else(|| invalid_value(offset + 11, "isolation mode".into()))?;
    let raw_profile: Option<String> = row.get(offset + 12)?;
    let sandbox_profile = match (isolation_mode, raw_profile) {
        (IsolationMode::SandboxPerRun, None) => Some(DEFAULT_SANDBOX_PROFILE.to_string()),
        (_, profile) => profile,
    };
    Ok(LoopRecord {
        id: row.get(offset)?,
        user_id: row.get(offset + 1)?,
        organization_id: row.get(offset + 2)?,
        repository_id: row.get(offset + 3)?,
        slug,
        name: row.get(offset + 5)?,
        goal: row.get(offset + 6)?,
        isolation_mode,
        sandbox_profile,
        version: row.get(offset + 7)?,
        created_at_ms: row.get(offset + 8)?,
        updated_at_ms: row.get(offset + 9)?,
        archived_at_ms: row.get(offset + 10)?,
    })
}

pub(super) fn read_loop(
    connection: &Connection,
    user_id: &str,
    loop_id: &str,
) -> Result<Option<LoopRecord>, String> {
    let query = format!(
        "SELECT {LOOP_COLUMNS}
         FROM loops AS lp
         JOIN repositories AS repository
           ON repository.id=lp.repository_id
          AND repository.user_id=lp.user_id
          AND repository.deleted_at IS NULL
         WHERE lp.id=?1 AND lp.user_id=?2"
    );
    connection
        .query_row(&query, params![loop_id, user_id], |row| row_to_loop(row, 0))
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
    pub fn loop_by_id(&self, user_id: &str, loop_id: &str) -> Result<Option<LoopRecord>, String> {
        let connection = self.lock_connection()?;
        read_loop(&connection, user_id, loop_id)
    }
}
