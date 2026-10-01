//! SQLite connection open and PRAGMA configuration.

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::{Connection, OpenFlags};
use std::path::Path;

/// Opens a SQLite connection with the standard required PRAGMAs.
pub fn open_connection(path: &Path) -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;

    configure_pragmas(&conn)?;
    Ok(conn)
}

pub fn open_database(path: &Path) -> Result<Connection, MemoryProtocolError> {
    open_connection(path).map_err(|e| MemoryProtocolError::Internal(e.to_string()))
}

/// Applies required reliability and security PRAGMAs to an open SQLite connection.
pub fn configure_pragmas(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         PRAGMA synchronous = FULL;
         PRAGMA busy_timeout = 5000;
         PRAGMA trusted_schema = OFF;",
    )?;
    Ok(())
}
