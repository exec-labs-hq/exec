//! Each browser file starts at production schema 1. Its SQLite application ID
//! distinguishes that schema from the unmarked development versions.

use rusqlite::{Connection, Error, Transaction, TransactionBehavior};

const VERSION: i64 = 1;
const PROFILE_ID: i64 = i32::from_be_bytes(*b"EXBR") as i64;
const REGISTRY_ID: i64 = i32::from_be_bytes(*b"EXPR") as i64;
const PROFILE_SQL: &str = include_str!("profile_v1.sql");
const REGISTRY_SQL: &str = include_str!("registry_v1.sql");

pub(super) fn migrate_profile(connection: &Connection) -> rusqlite::Result<()> {
    initialize(connection, PROFILE_ID, PROFILE_SQL, |tx, previous| {
        if !(1..=4).contains(&previous) || !has_tables(tx, ["history", "logins"])? {
            return Err(unsupported());
        }
        if previous < 4 {
            tx.execute_batch("ALTER TABLE logins DROP COLUMN created_ms;")?;
        }
        if (2..=3).contains(&previous) {
            tx.execute_batch("ALTER TABLE imported_profile DROP COLUMN browser;")?;
        }
        Ok(())
    })
}

pub(crate) fn migrate_registry(connection: &Connection) -> rusqlite::Result<()> {
    initialize(connection, REGISTRY_ID, REGISTRY_SQL, |tx, previous| {
        if !(1..=2).contains(&previous) || !has_tables(tx, ["profiles", "settings"])? {
            return Err(unsupported());
        }
        Ok(())
    })
}

fn initialize(
    connection: &Connection,
    application_id: i64,
    schema: &str,
    adopt: impl FnOnce(&Connection, i64) -> rusqlite::Result<()>,
) -> rusqlite::Result<()> {
    if pragma(connection, "application_id")? == application_id
        && pragma(connection, "user_version")? == VERSION
    {
        return Ok(());
    }

    let tx = Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    let identity = pragma(&tx, "application_id")?;
    let version = pragma(&tx, "user_version")?;
    match (identity, version) {
        (id, VERSION) if id == application_id => return tx.commit(),
        (0, 0) => {
            let empty = tx.query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*')",
                [],
                |row| row.get::<_, bool>(0),
            )?;
            if !empty {
                return Err(unsupported());
            }
        }
        (0, previous) => adopt(&tx, previous)?,
        _ => return Err(unsupported()),
    }
    tx.execute_batch(schema)?;
    tx.pragma_update(None, "application_id", application_id)?;
    tx.pragma_update(None, "user_version", VERSION)?;
    tx.commit()
}

fn pragma(connection: &Connection, name: &str) -> rusqlite::Result<i64> {
    connection.pragma_query_value(None, name, |row| row.get(0))
}

fn has_tables(connection: &Connection, tables: [&str; 2]) -> rusqlite::Result<bool> {
    connection.query_row(
        "SELECT count(*) = 2 FROM sqlite_schema WHERE type = 'table' AND name IN (?1, ?2)",
        tables,
        |row| row.get(0),
    )
}

fn unsupported() -> Error {
    Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_SCHEMA),
        Some("Browser database schema is unsupported".to_owned()),
    )
}
