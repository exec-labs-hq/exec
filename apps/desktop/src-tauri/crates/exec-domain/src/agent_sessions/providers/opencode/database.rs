use std::fs::File;
use std::path::Path;
use std::time::Instant;

use rusqlite::{Connection, Error, ErrorCode, OpenFlags};

use super::types::DATABASE_BUSY_TIMEOUT;
use super::OpenCodeReadError;

pub fn open_read_only(path: &Path, deadline: Instant) -> Result<Connection, OpenCodeReadError> {
    if Instant::now() >= deadline {
        return Err(OpenCodeReadError::TimedOut);
    }
    match File::open(path) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            return Err(OpenCodeReadError::PermissionDenied);
        }
        Err(_) => return Err(OpenCodeReadError::Unavailable),
    }
    let mut connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| database_error(error, OpenCodeReadError::Unavailable))?;
    connection
        .busy_timeout(DATABASE_BUSY_TIMEOUT)
        .map_err(|error| database_error(error, OpenCodeReadError::Unavailable))?;
    connection
        .progress_handler(10_000, Some(move || Instant::now() >= deadline))
        .map_err(|error| database_error(error, OpenCodeReadError::Unavailable))?;
    Ok(connection)
}

pub fn database_error(error: Error, fallback: OpenCodeReadError) -> OpenCodeReadError {
    match error {
        Error::SqliteFailure(sqlite, _) if sqlite.code == ErrorCode::OperationInterrupted => {
            OpenCodeReadError::TimedOut
        }
        _ => fallback,
    }
}

pub fn ensure_database(path: &Path) -> Result<(), OpenCodeReadError> {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(()),
        Ok(_) => Err(OpenCodeReadError::IncompatibleSchema),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(OpenCodeReadError::Missing)
        }
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            Err(OpenCodeReadError::PermissionDenied)
        }
        Err(_) => Err(OpenCodeReadError::Unavailable),
    }
}
