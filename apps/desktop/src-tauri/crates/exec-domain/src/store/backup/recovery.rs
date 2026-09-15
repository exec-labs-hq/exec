use std::path::Path;

use rusqlite::{Connection, OpenFlags};

use super::super::db_error;
use super::validation::validate_backup;

/// Create a separately validated recovery database from a backup.
///
/// Recovery never overwrites a database in place.  The caller receives a new,
/// self-contained SQLite file that can be inspected or selected before the
/// application opens it.  This deliberately avoids split-brain behavior with
/// a running Store and is portable across macOS and Windows rename semantics.
pub fn restore_backup_to(backup: &Path, destination: &Path) -> Result<(), String> {
    validate_backup(backup)?;
    if destination.exists() {
        return Err(format!(
            "recovery destination already exists: {}",
            destination.display()
        ));
    }
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let staging = destination.with_extension("db.restore.partial");
    let _ = std::fs::remove_file(&staging);
    let source =
        Connection::open_with_flags(backup, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(db_error)?;
    let copy_result = source.execute(
        "VACUUM INTO ?1",
        [staging.to_str().ok_or("recovery path is not valid UTF-8")?],
    );
    drop(source);
    match copy_result {
        Ok(_) => {
            if let Err(error) = validate_backup(&staging) {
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

pub fn sync_parent_directory(parent: Option<&Path>) {
    if let Some(parent) = parent {
        if let Ok(directory) = std::fs::File::open(parent) {
            let _ = directory.sync_all();
        }
    }
}
