use std::fs::File;
use std::path::Path;
use std::time::Instant;

use rusqlite::{Connection, Error, ErrorCode, OpenFlags};

use super::types::DATABASE_BUSY_TIMEOUT;
use super::AntigravityReadError;

pub fn open_read_only(path: &Path, deadline: Instant) -> Result<Connection, AntigravityReadError> {
    if Instant::now() >= deadline {
        return Err(AntigravityReadError::TimedOut);
    }
    match File::open(path) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            return Err(AntigravityReadError::PermissionDenied);
        }
        Err(_) => return Err(AntigravityReadError::Unavailable),
    }
    let mut connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| database_error(error, AntigravityReadError::Unavailable))?;
    connection
        .busy_timeout(DATABASE_BUSY_TIMEOUT)
        .map_err(|error| database_error(error, AntigravityReadError::Unavailable))?;
    connection
        .progress_handler(10_000, Some(move || Instant::now() >= deadline))
        .map_err(|error| database_error(error, AntigravityReadError::Unavailable))?;
    Ok(connection)
}

pub fn database_error(error: Error, fallback: AntigravityReadError) -> AntigravityReadError {
    match error {
        Error::SqliteFailure(sqlite, _) if sqlite.code == ErrorCode::OperationInterrupted => {
            AntigravityReadError::TimedOut
        }
        _ => fallback,
    }
}

pub fn ensure_database(path: &Path) -> Result<(), AntigravityReadError> {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(()),
        Ok(_) => Err(AntigravityReadError::IncompatibleSchema),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(AntigravityReadError::Missing)
        }
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            Err(AntigravityReadError::PermissionDenied)
        }
        Err(_) => Err(AntigravityReadError::Unavailable),
    }
}
