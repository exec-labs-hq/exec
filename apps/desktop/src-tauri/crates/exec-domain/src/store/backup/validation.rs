use std::path::Path;

use rusqlite::{Connection, OpenFlags};

use super::super::{db_error, migrations};

/// Validate that a backup is a complete database this build can safely open.
///
/// The connection is read-only so validation can never create a WAL file,
/// apply a migration, or otherwise mutate the backup being inspected.
pub fn validate_backup(path: &Path) -> Result<(), String> {
    validate_backup_at_version(path, migrations::latest_version())
}

/// Validate a backup captured before a known schema transition.
///
/// A pre-transition snapshot intentionally does not match the running
/// application's latest schema version. The caller must therefore provide the
/// exact version it is protecting instead of weakening normal backup checks.
pub(super) fn validate_backup_at_version(path: &Path, expected_version: i64) -> Result<(), String> {
    let connection =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(db_error)?;
    let version = connection
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(db_error)?;
    if version != expected_version {
        return Err("backup schema is incompatible with this version of Exec".into());
    }
    let quick_check = connection
        .query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))
        .map_err(db_error)?;
    if quick_check != "ok" {
        return Err("backup integrity check failed".into());
    }
    let foreign_key_violations = connection
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get::<_, i64>(0)
        })
        .map_err(db_error)?;
    if foreign_key_violations != 0 {
        return Err("backup has foreign-key violations".into());
    }
    Ok(())
}
