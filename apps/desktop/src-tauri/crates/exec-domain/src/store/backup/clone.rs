use std::path::Path;

use super::super::Store;

impl Store {
    /// On macOS, make a copy-on-write pair of the stable database and its WAL
    /// while holding the sole writer's lock. SQLite folds committed WAL pages
    /// into the private clone after the writer lock has been released.
    pub(super) fn clone_backup_candidate(&self, destination: &Path) -> Result<bool, String> {
        #[cfg(target_os = "macos")]
        return self.clone_backup_candidate_with(destination, clone_file);
        #[cfg(not(target_os = "macos"))]
        {
            let _ = destination;
            Ok(false)
        }
    }

    #[cfg(any(target_os = "macos", test))]
    pub(super) fn clone_backup_candidate_with(
        &self,
        destination: &Path,
        clone: impl Fn(&Path, &Path) -> std::io::Result<()>,
    ) -> Result<bool, String> {
        use super::super::db_error;
        use rusqlite::{Connection, OpenFlags};

        let Some(source) = &self.path else {
            return Ok(false);
        };
        let cloned = {
            // Exec disables automatic checkpointing on the source. Its only
            // production checkpoint, on shutdown, also takes this mutex.
            let _writer = self.lock_connection()?;
            clone_database_files(source, destination, clone)
        };
        if let Err(error) = cloned {
            // A full-volume error is not a reason to start a full-size copy.
            if error.kind() == std::io::ErrorKind::StorageFull {
                return Err(error.to_string());
            }
            return Ok(false);
        }
        let private = Connection::open_with_flags(destination, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(db_error)?;
        let mode: String = private
            .query_row("PRAGMA journal_mode=DELETE", [], |row| row.get(0))
            .map_err(db_error)?;
        if mode != "delete" {
            return Err("could not make a standalone backup checkpoint".into());
        }
        private.close().map_err(|(_, error)| db_error(error))?;
        Ok(true)
    }
}

#[cfg(any(target_os = "macos", test))]
fn clone_database_files(
    source: &Path,
    destination: &Path,
    clone: impl Fn(&Path, &Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind};

    clone(source, destination)?;
    let wal = sqlite_wal_path(source);
    match std::fs::symlink_metadata(&wal) {
        Ok(metadata) if metadata.is_file() => clone(&wal, &sqlite_wal_path(destination)),
        Ok(_) => Err(Error::new(
            ErrorKind::InvalidData,
            "unexpected database log type",
        )),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

#[cfg(any(target_os = "macos", test))]
fn sqlite_wal_path(database: &Path) -> std::path::PathBuf {
    let mut name = database.as_os_str().to_os_string();
    name.push("-wal");
    name.into()
}

#[cfg(target_os = "macos")]
fn clone_file(source: &Path, destination: &Path) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let source = CString::new(source.as_os_str().as_bytes())?;
    let destination = CString::new(destination.as_os_str().as_bytes())?;
    // SAFETY: Both paths are valid NUL-terminated strings which outlive the syscall.
    if unsafe { libc::clonefile(source.as_ptr(), destination.as_ptr(), 0) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}
