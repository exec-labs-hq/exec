//! The memory-owned ledger inside exec.db never touches Exec's migration ledger.

use super::migrate::MigrationError;
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};

const BASELINE: &str = include_str!("../../migrations/0001_exec_db_baseline.sql");
const NOTE_SEARCH: &str = include_str!("../../migrations/0002_note_search.sql");
const RECOVERY_INDEX: &str = include_str!("../../migrations/0003_recovery_state_index.sql");
const CHAT_PROCESSING_HOLD: &str = include_str!("../../migrations/0004_chat_processing_hold.sql");
const REMOVE_DROID: &str = include_str!("../../migrations/0005_remove_droid.sql");
const TRAJECTORY_SEARCH: &str =
    include_str!("../../migrations/0006_trajectory_search_projection.sql");

/// Applies migrations 1-5 always, and 6 only when the optimization is switched on. A database that
/// never enabled it stays at version 5, so an earlier build can still open it. Once 6 is applied it
/// is part of the ledger, and a build that predates it refuses the database.
pub fn run_runtime_migrations(conn: &mut Connection) -> Result<(), MigrationError> {
    run_runtime_migrations_with(
        conn,
        crate::switch::enabled(crate::switch::TRAJECTORY_SEARCH),
    )
}

pub fn run_runtime_migrations_with(
    conn: &mut Connection,
    projection: bool,
) -> Result<(), MigrationError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS memory_schema_migrations(
        version INTEGER PRIMARY KEY,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL)",
    )?;
    let version: u32 = tx.query_row(
        "SELECT COALESCE(MAX(version),0) FROM memory_schema_migrations",
        [],
        |r| r.get(0),
    )?;
    if version > 6 {
        return Err(MigrationError::NewerSchema(version, 6));
    }
    let mut ledger = vec![
        (1, BASELINE),
        (2, NOTE_SEARCH),
        (3, RECOVERY_INDEX),
        (4, CHAT_PROCESSING_HOLD),
        (5, REMOVE_DROID),
    ];
    if projection || version >= 6 {
        ledger.push((6, TRAJECTORY_SEARCH));
    }
    for (number, sql) in ledger {
        let checksum = format!("{:x}", Sha256::digest(sql.as_bytes()));
        let applied: Option<String> = tx
            .query_row(
                "SELECT checksum FROM memory_schema_migrations WHERE version=?1",
                [number],
                |r| r.get(0),
            )
            .optional()?;
        match applied {
            Some(old) if old != checksum => {
                return Err(MigrationError::ChecksumMismatch(number, checksum, old))
            }
            Some(_) => {}
            None => {
                tx.execute_batch(sql)?;
                tx.execute(
                    "INSERT INTO memory_schema_migrations VALUES(?1,?2,?3)",
                    params![number, checksum, Utc::now().timestamp()],
                )?;
            }
        }
    }
    tx.commit().map_err(MigrationError::Database)
}
