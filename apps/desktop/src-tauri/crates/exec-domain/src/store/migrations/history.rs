use rusqlite::Connection;
use sha2::{Digest, Sha256};

use super::{latest_version, MigrationError, V1};

// A new column name makes old binaries fail their read of the ledger instead
// of treating the new baseline as version 1 of their development history.
pub(super) const PRODUCTION_LEDGER: &str = "
CREATE TABLE schema_migrations(
    production_version INTEGER PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at INTEGER NOT NULL
) STRICT;";

#[derive(PartialEq, Eq)]
pub(super) enum State {
    Uninitialized,
    Current,
}

pub(super) fn inspect(connection: &Connection) -> Result<State, MigrationError> {
    let (has_ledger, has_memory, has_objects) = connection.query_row(
        "SELECT
            EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations'),
            EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='memory_schema_migrations'),
            EXISTS(SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*')",
        [],
        |row| Ok((row.get::<_, bool>(0)?, row.get::<_, bool>(1)?, row.get::<_, bool>(2)?)),
    )?;
    if !has_ledger {
        return if !has_objects || has_memory {
            Ok(State::Uninitialized)
        } else {
            Err(MigrationError::IncompatibleHistory)
        };
    }

    let (production, legacy) = connection.query_row(
        "SELECT
            EXISTS(SELECT 1 FROM pragma_table_info('schema_migrations') WHERE name='production_version'),
            EXISTS(SELECT 1 FROM pragma_table_info('schema_migrations') WHERE name='version')",
        [],
        |row| Ok((row.get::<_, bool>(0)?, row.get::<_, bool>(1)?)),
    )?;
    match (production, legacy) {
        (true, false) => inspect_production(connection),
        (false, true) => {
            let version = connection.query_row(
                "SELECT COALESCE(MAX(version),0) FROM schema_migrations",
                [],
                |row| row.get(0),
            )?;
            Err(MigrationError::UnsupportedLegacy { version })
        }
        _ => Err(MigrationError::IncompatibleHistory),
    }
}

fn inspect_production(connection: &Connection) -> Result<State, MigrationError> {
    let mut statement = connection.prepare(
        "SELECT production_version, checksum FROM schema_migrations ORDER BY production_version LIMIT 2",
    )?;
    let mut rows = statement.query([])?;
    let Some(row) = rows.next()? else {
        return Err(MigrationError::IncompatibleHistory);
    };
    let valid = row.get::<_, i64>(0)? == latest_version()
        && row.get::<_, String>(1)? == baseline_checksum();
    if valid && rows.next()?.is_none() {
        Ok(State::Current)
    } else {
        Err(MigrationError::IncompatibleHistory)
    }
}

pub(super) fn baseline_checksum() -> String {
    let mut checksum = Sha256::new();
    for section in V1 {
        checksum.update(section.as_bytes());
    }
    format!("{:x}", checksum.finalize())
}
