//! SQLite production baseline and migration lifecycle for the desktop domain.
//!
//! A separately owned memory ledger may share this database. This module owns
//! only the desktop schema and its `schema_migrations` ledger.

use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use rusqlite::{params, Connection, Transaction, TransactionBehavior};

mod history;
mod preflight;

pub use preflight::{preflight, preflight_controlled, requires_upgrade, MigrationPreflightError};

#[cfg(test)]
mod production_tests;

const V1: &[&str] = &[
    include_str!("migrations/schema/core.sql"),
    include_str!("migrations/schema/loops.sql"),
    include_str!("migrations/schema/mcp.sql"),
    include_str!("migrations/schema/orchestration_mail.sql"),
    include_str!("migrations/schema/orchestration.sql"),
    include_str!("migrations/schema/repository_settings.sql"),
    include_str!("migrations/schema/transcript_content.sql"),
    include_str!("migrations/schema/transcripts.sql"),
    include_str!("migrations/schema/triggers.sql"),
];

/// The desktop schema version of a freshly opened database.
pub fn latest_version() -> i64 {
    1
}

/// Read the active production version for a health check or backup validation.
pub(super) fn current_version(connection: &Connection) -> Result<i64, MigrationError> {
    match history::inspect(connection)? {
        history::State::Current => Ok(latest_version()),
        history::State::Uninitialized => Ok(0),
    }
}

/// Why a database could not be brought to the production schema.
#[derive(Debug)]
pub enum MigrationError {
    Database(rusqlite::Error),
    UnsupportedLegacy { version: i64 },
    IncompatibleHistory,
}

impl fmt::Display for MigrationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Database(error) => write!(formatter, "{error}"),
            Self::UnsupportedLegacy { version } => write!(
                formatter,
                "Exec found an older local database (version {version}). Preserve it before starting with a fresh database."
            ),
            Self::IncompatibleHistory => write!(
                formatter,
                "This version of Exec cannot open this local data. Check for an Exec update."
            ),
        }
    }
}

impl std::error::Error for MigrationError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            _ => None,
        }
    }
}

impl From<rusqlite::Error> for MigrationError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

/// Observable startup phases for the blocking SQLite initialization.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MigrationPhase {
    CheckingSpace,
    CheckingConversations,
    UpdatingConversations,
    VerifyingUpdate,
}

pub type MigrationProgress = Arc<dyn Fn(MigrationPhase) + Send + Sync>;

#[derive(Clone)]
pub struct MigrationControl {
    cancelled: Arc<AtomicBool>,
    progress: MigrationProgress,
}

impl MigrationControl {
    pub fn new(cancelled: Arc<AtomicBool>, progress: MigrationProgress) -> Self {
        Self {
            cancelled,
            progress,
        }
    }

    fn uncontrolled() -> Self {
        Self::new(Arc::new(AtomicBool::new(false)), Arc::new(|_| {}))
    }

    fn phase(&self, phase: MigrationPhase) {
        (self.progress)(phase);
    }

    fn install_interrupt_handler(&self, connection: &mut Connection) -> rusqlite::Result<()> {
        let cancelled = self.cancelled.clone();
        connection.progress_handler(1_000, Some(move || cancelled.load(Ordering::Acquire)))
    }

    fn check_cancelled(&self) -> Result<(), MigrationError> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_INTERRUPT),
                None,
            )
            .into());
        }
        Ok(())
    }
}

/// Initialize an empty desktop schema and report the versions applied.
pub fn run(connection: &mut Connection) -> Result<Vec<i64>, MigrationError> {
    run_controlled(connection, &MigrationControl::uncontrolled())
}

pub fn run_controlled(
    connection: &mut Connection,
    control: &MigrationControl,
) -> Result<Vec<i64>, MigrationError> {
    control.check_cancelled()?;
    if history::inspect(connection)? == history::State::Current {
        return Ok(Vec::new());
    }

    control.install_interrupt_handler(connection)?;
    let result = initialize(connection, control);
    let cleanup = connection.progress_handler(0, None::<fn() -> bool>);
    result.and_then(|applied| cleanup.map(|()| applied).map_err(MigrationError::from))
}

fn initialize(
    connection: &Connection,
    control: &MigrationControl,
) -> Result<Vec<i64>, MigrationError> {
    let tx = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    // Another connection may have initialized the schema while we waited for
    // the SQLite write reservation.
    if history::inspect(&tx)? == history::State::Current {
        return Ok(Vec::new());
    }
    control.phase(MigrationPhase::UpdatingConversations);
    for section in V1 {
        control.check_cancelled()?;
        tx.execute_batch(section)?;
    }
    control.phase(MigrationPhase::VerifyingUpdate);
    control.check_cancelled()?;
    let foreign_keys_ok = tx.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
        [],
        |row| row.get::<_, bool>(0),
    )?;
    let quick_check = tx.query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))?;
    if !foreign_keys_ok || quick_check != "ok" {
        return Err(rusqlite::Error::ExecuteReturnedResults.into());
    }

    tx.execute_batch(history::PRODUCTION_LEDGER)?;
    tx.execute(
        "INSERT INTO schema_migrations(production_version, checksum, applied_at)
         VALUES(?1, ?2, ?3)",
        params![
            latest_version(),
            history::baseline_checksum(),
            chrono::Utc::now().timestamp()
        ],
    )?;
    control.check_cancelled()?;
    tx.commit()?;
    Ok(vec![latest_version()])
}
