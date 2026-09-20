//! One-time safety copies made before the Unified Run Model schema transform.

mod archive;

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};

use super::super::db_error;
use super::recovery::sync_parent_directory;
use super::validation::validate_backup_at_version;

const LEGACY_SCHEMA_VERSION: i64 = 38;

/// Create the two durable artifacts required before V39 can be applied.
///
/// This operation is idempotent only when existing artifacts validate. It
/// never replaces a prior copy, because an overwritten backup is not a backup.
pub fn create_pre_v39_backup(
    database: &Path,
    database_backup: &Path,
    exec_archive: &Path,
    worktree_roots: &[PathBuf],
) -> Result<(), String> {
    copy_database(database, database_backup)?;
    archive::create(exec_archive, worktree_roots)
}

fn copy_database(source: &Path, destination: &Path) -> Result<(), String> {
    if destination.exists() {
        return validate_backup_at_version(destination, LEGACY_SCHEMA_VERSION);
    }
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }

    let staging = partial_path(destination, "sqlite");
    let _ = std::fs::remove_file(&staging);
    let connection = Connection::open_with_flags(
        source,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(db_error)?;
    let result = connection.execute(
        "VACUUM INTO ?1",
        [staging.to_str().ok_or("backup path is not valid UTF-8")?],
    );
    drop(connection);

    match result {
        Ok(_) => {
            if let Err(error) = validate_backup_at_version(&staging, LEGACY_SCHEMA_VERSION) {
                let _ = std::fs::remove_file(&staging);
                return Err(error);
            }
            std::fs::rename(&staging, destination).map_err(|error| error.to_string())?;
            sync_parent_directory(destination.parent());
            Ok(())
        }
        Err(error) => {
            let _ = std::fs::remove_file(&staging);
            Err(db_error(error))
        }
    }
}

fn partial_path(destination: &Path, suffix: &str) -> PathBuf {
    let mut value = destination.as_os_str().to_os_string();
    value.push(format!(".{suffix}.partial"));
    PathBuf::from(value)
}
