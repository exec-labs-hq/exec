//! SQLite connection open and PRAGMA configuration.

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::{Connection, OpenFlags};
use std::os::unix::fs::MetadataExt;
use std::path::Path;

#[derive(Clone, Copy)]
pub(super) struct DatabaseIdentity {
    device: u64,
    inode: u64,
}

pub(super) fn identity(path: &Path) -> Result<DatabaseIdentity, rusqlite::Error> {
    let metadata = std::fs::symlink_metadata(path)
        .map_err(|_| rusqlite::Error::InvalidPath(path.to_owned()))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(rusqlite::Error::InvalidPath(path.to_owned()));
    }
    Ok(DatabaseIdentity {
        device: metadata.dev(),
        inode: metadata.ino(),
    })
}
pub(super) fn validate_identity(
    path: &Path,
    expected: Option<DatabaseIdentity>,
) -> Result<(), rusqlite::Error> {
    let expected = expected.ok_or_else(|| rusqlite::Error::InvalidPath(path.to_owned()))?;
    let actual = identity(path)?;
    if actual.device != expected.device || actual.inode != expected.inode {
        return Err(rusqlite::Error::InvalidPath(path.to_owned()));
    }
    Ok(())
}
pub(super) fn open_pinned_reader(
    path: &Path,
    expected: Option<DatabaseIdentity>,
) -> Result<Connection, rusqlite::Error> {
    validate_identity(path, expected)?;
    let conn = Connection::open_with_flags(
        physical_path(path)?,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    configure_pragmas(&conn)?;
    validate_identity(path, expected)?;
    Ok(conn)
}

// macOS system paths such as /var are aliases. Resolve the parent while refusing a linked DB leaf.
fn physical_path(path: &Path) -> Result<std::path::PathBuf, rusqlite::Error> {
    if path.as_os_str() == ":memory:" {
        return Ok(path.to_owned());
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let parent = parent
        .canonicalize()
        .map_err(|_| rusqlite::Error::InvalidPath(path.to_owned()))?;
    let filename = path
        .file_name()
        .ok_or_else(|| rusqlite::Error::InvalidPath(path.to_owned()))?;
    Ok(parent.join(filename))
}

/// Opens a SQLite connection with the standard required PRAGMAs.
pub fn open_connection(path: &Path) -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open_with_flags(
        physical_path(path)?,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW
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
