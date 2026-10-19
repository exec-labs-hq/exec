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

pub fn run_runtime_migrations(conn: &mut Connection) -> Result<(), MigrationError> {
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
    if version > 5 {
        return Err(MigrationError::NewerSchema(version, 5));
    }
    for (number, sql) in [
        (1, BASELINE),
        (2, NOTE_SEARCH),
        (3, RECOVERY_INDEX),
        (4, CHAT_PROCESSING_HOLD),
        (5, REMOVE_DROID),
    ] {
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
