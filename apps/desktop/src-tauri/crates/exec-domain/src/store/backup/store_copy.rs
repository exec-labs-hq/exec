use std::path::Path;

use super::super::{db_error, Store};
use super::recovery::sync_parent_directory;
use super::validation::validate_backup;

impl Store {
    /// Write a self-contained copy of all committed data to `destination`.
    ///
    /// Fails if `destination` already exists, so a backup never overwrites an
    /// older good one by accident.
    // The backup/restore drill lands with the L0 migration-health audit; L5
    // gives it its callers (pre-migration safety copy, user-requested export,
    // and the recovery path for an inconsistent schema history).
    #[allow(dead_code)]
    pub fn backup_to(&self, destination: &Path) -> Result<(), String> {
        if destination.exists() {
            return Err(format!(
                "backup destination already exists: {}",
                destination.display()
            ));
        }
        if let Some(parent) = destination.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }

        let staging = destination.with_extension("db.partial");
        // A leftover staging file from an earlier crash is not a backup.
        let _ = std::fs::remove_file(&staging);

        let connection = self.lock_connection()?;
        // `VACUUM INTO` takes a read lock for the duration and refuses to run
        // inside a transaction, so it cannot capture a half-written ledger
        // append.
        let result = connection.execute(
            "VACUUM INTO ?1",
            [staging.to_str().ok_or("backup path is not valid UTF-8")?],
        );
        drop(connection);

        match result {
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
}
