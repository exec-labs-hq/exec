//! Trajectory search served from an external-content index (RFC-B3).
//!
//! Phases, stored in `trajectory_search_state`:
//! - `off`: the projection is absent or empty. `trajectory_fts` serves.
//! - `building`: triggers keep the new index current and a bounded, resumable backfill maps the
//!   events that were there before. `trajectory_fts` still serves, and is still written.
//! - `ready`: every event with text is indexed. The new index serves and `trajectory_fts` is still
//!   written, so switching the optimization off loses nothing.
//! - `cutover`: `trajectory_fts` is dropped, which is where the disk is returned. This cannot be
//!   undone, so it needs its own switch and never happens as a side effect of building.
//!
//! The only startup input is whether each switch is on. See `reconcile`.

use chrono::Utc;
use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

mod backfill;
mod task;
mod triggers;

pub use backfill::{backfill_batch, Progress, BATCH_BYTES, BATCH_EVENTS};
pub use task::run as run_build_task;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Off,
    Building,
    Ready,
    Cutover,
}

impl Phase {
    fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Building => "building",
            Self::Ready => "ready",
            Self::Cutover => "cutover",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "off" => Self::Off,
            "building" => Self::Building,
            "ready" => Self::Ready,
            "cutover" => Self::Cutover,
            _ => return None,
        })
    }
}

/// Which index answers a search.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchIndex {
    /// `trajectory_fts`, the standalone index with its own copy of the text.
    Standalone,
    /// `trajectory_search`, the external-content index.
    External,
}

fn internal(error: impl std::fmt::Display) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

/// Checks all projection objects together during startup.
pub(super) fn schema_installed(conn: &Connection) -> rusqlite::Result<bool> {
    let count: u32 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_schema
         WHERE (type = 'table' AND name IN
             ('trajectory_search', 'trajectory_search_map', 'trajectory_search_state'))
            OR (type = 'view' AND name = 'trajectory_search_source')",
        [],
        |row| row.get(0),
    )?;
    match count {
        0 => Ok(false),
        4 => Ok(true),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

/// Creates the empty projection without advancing the production schema ledger.
pub(super) fn initialize_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(include_str!("trajectory_search/schema.sql"))
}

/// Whether the projection has been initialized.
pub fn available(conn: &Connection) -> Result<bool, MemoryProtocolError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'trajectory_search_state')",
        [],
        |row| row.get::<_, i64>(0),
    )
    .map(|found| found != 0)
    .map_err(internal)
}

pub fn phase(conn: &Connection) -> Result<Phase, MemoryProtocolError> {
    if !available(conn)? {
        return Ok(Phase::Off);
    }
    let raw: String = conn
        .query_row(
            "SELECT phase FROM trajectory_search_state WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .map_err(internal)?;
    Phase::parse(&raw).ok_or_else(|| internal(format!("unknown search phase {raw}")))
}

pub fn index_in_use(conn: &Connection) -> Result<SearchIndex, MemoryProtocolError> {
    Ok(match phase(conn)? {
        Phase::Ready | Phase::Cutover => SearchIndex::External,
        Phase::Off | Phase::Building => SearchIndex::Standalone,
    })
}

/// Whether `trajectory_fts` still exists and must be kept current.
pub fn standalone_present(conn: &Connection) -> Result<bool, MemoryProtocolError> {
    Ok(phase(conn)? != Phase::Cutover)
}

fn set_phase(conn: &Connection, phase: Phase, cursor: &str) -> Result<(), MemoryProtocolError> {
    conn.execute(
        "UPDATE trajectory_search_state SET phase = ?1, cursor_id = ?2, updated_at = ?3 WHERE id = 1",
        params![phase.as_str(), cursor, Utc::now().timestamp()],
    )
    .map_err(internal)?;
    Ok(())
}

fn clear_index(conn: &Connection) -> Result<(), MemoryProtocolError> {
    conn.execute_batch(
        "INSERT INTO trajectory_search(trajectory_search) VALUES('delete-all');
         DELETE FROM trajectory_search_map;",
    )
    .map_err(internal)
}

/// Brings the database in line with the switches at start-up, in one transaction.
///
/// A database without a projection is left alone. Turning the optimization off before
/// cutover removes the triggers and the derived rows, so a later turn-on rebuilds from nothing
/// instead of trusting an index that stopped being maintained. After cutover there is nothing to
/// go back to, so the triggers stay and the external index keeps serving.
pub fn reconcile(
    conn: &mut Connection,
    build: bool,
    cutover: bool,
) -> Result<Phase, MemoryProtocolError> {
    if !available(conn)? {
        return Ok(Phase::Off);
    }
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    let current = phase(&tx)?;
    let next = match (current, build) {
        (Phase::Cutover, _) => {
            triggers::install(&tx).map_err(internal)?;
            Phase::Cutover
        }
        (Phase::Off, true) => {
            clear_index(&tx)?;
            triggers::install(&tx).map_err(internal)?;
            set_phase(&tx, Phase::Building, "")?;
            Phase::Building
        }
        (Phase::Building | Phase::Ready, true) => {
            triggers::install(&tx).map_err(internal)?;
            current
        }
        (Phase::Building | Phase::Ready, false) => {
            triggers::remove(&tx).map_err(internal)?;
            clear_index(&tx)?;
            set_phase(&tx, Phase::Off, "")?;
            Phase::Off
        }
        (Phase::Off, false) => Phase::Off,
    };
    let next = if cutover && next == Phase::Ready {
        tx.execute_batch("DROP TABLE IF EXISTS trajectory_fts")
            .map_err(internal)?;
        set_phase(&tx, Phase::Cutover, "")?;
        Phase::Cutover
    } else {
        next
    };
    tx.commit().map_err(internal)?;
    Ok(next)
}

/// Rebuilds the external index from the events, for the full reindex operation.
pub fn rebuild(conn: &Connection) -> Result<(), MemoryProtocolError> {
    clear_index(conn)?;
    conn.execute_batch(
        "INSERT INTO trajectory_search_map(event_id)
           SELECT id FROM trajectory_events WHERE content_redacted IS NOT NULL ORDER BY rowid;
         INSERT INTO trajectory_search(trajectory_search) VALUES('rebuild');",
    )
    .map_err(internal)
}

/// Drops the standalone index rows of the chats of one agent, while that index still exists.
pub fn delete_standalone_rows(
    conn: &Connection,
    harness_id: &str,
) -> Result<(), MemoryProtocolError> {
    if standalone_present(conn)? {
        conn.execute(
            "DELETE FROM trajectory_fts
             WHERE trajectory_id IN (SELECT id FROM trajectories WHERE harness_id = ?1)",
            params![harness_id],
        )
        .map_err(internal)?;
    }
    Ok(())
}

/// Number of events indexed by the external index, for tests and status.
pub fn mapped_events(conn: &Connection) -> Result<i64, MemoryProtocolError> {
    conn.query_row("SELECT COUNT(*) FROM trajectory_search_map", [], |row| {
        row.get(0)
    })
    .optional()
    .map(|count| count.unwrap_or(0))
    .map_err(internal)
}

/// How many of the maintenance triggers exist: all of them while the external index is maintained.
pub fn triggers_installed(conn: &Connection) -> Result<usize, MemoryProtocolError> {
    triggers::installed(conn).map_err(internal)
}
