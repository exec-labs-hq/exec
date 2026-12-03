//! The memory-owned ledger inside exec.db never touches Exec's migration ledger.

use super::{migrate::MigrationError, trajectory_search};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};

const BASELINE: &str = concat!(
    include_str!("../../migrations/0001_production_baseline.sql"),
    include_str!("../search/note_search.sql"),
);
const BASELINE_VERSION: u32 = 1;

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
    let checksum = format!("{:x}", Sha256::digest(BASELINE.as_bytes()));
    let latest: Option<u32> = tx.query_row(
        "SELECT MAX(version) FROM memory_schema_migrations",
        [],
        |row| row.get(0),
    )?;
    let installed = trajectory_search::schema_installed(&tx)?;
    if let Some(version) = latest {
        let recorded: Option<String> = tx
            .query_row(
                "SELECT checksum FROM memory_schema_migrations WHERE version=?1",
                [BASELINE_VERSION],
                |row| row.get(0),
            )
            .optional()?;
        if recorded.as_deref() != Some(checksum.as_str()) {
            return Err(MigrationError::ResetRequired);
        }
        if version != BASELINE_VERSION {
            return Err(MigrationError::NewerSchema(version, BASELINE_VERSION));
        }
    } else {
        if installed {
            return Err(MigrationError::ResetRequired);
        }
        tx.execute_batch(BASELINE)?;
        tx.execute(
            "INSERT INTO memory_schema_migrations(version,checksum,applied_at) VALUES(?1,?2,?3)",
            params![BASELINE_VERSION, checksum, Utc::now().timestamp()],
        )?;
    }
    if projection && !installed {
        trajectory_search::initialize_schema(&tx)?;
    }
    tx.commit()?;
    Ok(())
}
