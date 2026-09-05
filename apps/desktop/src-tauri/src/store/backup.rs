//! Consistent point-in-time backup of the local SQLite database.
//!
//! Feature: `planning/features/2026-07-30-worktree-conversation-ledger.md` (L0
//! backup/restore drill, extended by L5).
//!
//! The database runs in WAL mode, so the `.db` file alone is **not** a backup:
//! recent commits may live only in `-wal` until a checkpoint. Copying the file
//! by itself produces a silently stale database. `VACUUM INTO` asks SQLite to
//! write a fully self-contained, defragmented copy of the committed state,
//! which is exactly the "quiesced backup path" the Technical PRD requires.
//!
//! Writing to a temporary name and renaming into place keeps a crash from
//! leaving a truncated file that looks like a usable backup.

// Backup creation is live today; validated recovery is intentionally prepared
// for the forthcoming recovery flow and remains covered by unit tests.
#![allow(dead_code)]

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use chrono::{Datelike, NaiveDateTime};
use rusqlite::{Connection, OpenFlags};

use super::{db_error, migrations, Store};

const BACKUP_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
const DAILY_BACKUP_RETENTION: usize = 7;
const WEEKLY_BACKUP_RETENTION: usize = 4;

pub(crate) fn spawn_scheduled_backup(
    store: Arc<Store>,
    root: PathBuf,
    runtime: Arc<crate::harness_host::runtime::HarnessHostRuntime>,
) {
    tauri::async_runtime::spawn(async move {
        loop {
            if !runtime.has_active_plan_sessions() && !runtime.has_active_turns() {
                let store = store.clone();
                let root = root.clone();
                let result = tauri::async_runtime::spawn_blocking(move || {
                    create_scheduled_backup(&store, &root)
                })
                .await;
                if let Ok(Err(error)) = result {
                    eprintln!("[backup] scheduled backup skipped: {error}");
                }
            }
            tokio::time::sleep(BACKUP_INTERVAL).await;
        }
    });
}

fn create_scheduled_backup(store: &Store, root: &Path) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|error| error.to_string())?;
    let mut backups = std::fs::read_dir(root)
        .map_err(|error| error.to_string())?
        .flatten()
        .filter(|entry| {
            entry
                .path()
                .extension()
                .is_some_and(|extension| extension == "db")
        })
        .collect::<Vec<_>>();
    backups.sort_by_key(|entry| {
        entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
    });
    if backups
        .last()
        .and_then(|entry| entry.metadata().ok())
        .and_then(|metadata| metadata.modified().ok())
        .and_then(|modified| SystemTime::now().duration_since(modified).ok())
        .is_some_and(|age| age < BACKUP_INTERVAL)
    {
        return Ok(());
    }
    let name = chrono::Utc::now()
        .format("exec-%Y-%m-%d-%H%M%S.db")
        .to_string();
    let backup = root.join(name);
    store.backup_to(&backup)?;
    let drill = root.join(format!(
        ".restore-drill-{}.db",
        uuid::Uuid::new_v4().simple()
    ));
    let validation = validate_backup(&backup)
        .and_then(|()| restore_backup_to(&backup, &drill))
        .and_then(|()| validate_backup(&drill));
    let _ = std::fs::remove_file(&drill);
    if let Err(error) = validation {
        let _ = std::fs::remove_file(&backup);
        return Err(error);
    }
    retire_stale_backups(root)
}

/// Keep the seven newest daily backups plus one older backup from each of the
/// four newest ISO weeks. Unrecognized files are never deleted.
pub(crate) fn retire_stale_backups(root: &Path) -> Result<(), String> {
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    let mut backups = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let stem = path.file_stem()?.to_str()?;
            let timestamp = stem.strip_prefix("exec-")?;
            let parsed = NaiveDateTime::parse_from_str(timestamp, "%Y-%m-%d-%H%M%S").ok()?;
            (path.extension().is_some_and(|extension| extension == "db")).then_some((parsed, path))
        })
        .collect::<Vec<_>>();
    backups.sort_by_key(|entry| std::cmp::Reverse(entry.0));

    let mut keep = HashSet::new();
    for (_, path) in backups.iter().take(DAILY_BACKUP_RETENTION) {
        keep.insert(path.clone());
    }
    let mut weeks = HashSet::new();
    for (timestamp, path) in backups.iter().skip(DAILY_BACKUP_RETENTION) {
        let week = (timestamp.iso_week().year(), timestamp.iso_week().week());
        if weeks.len() < WEEKLY_BACKUP_RETENTION && weeks.insert(week) {
            keep.insert(path.clone());
        }
    }
    for (_, path) in backups {
        if !keep.contains(&path) {
            std::fs::remove_file(path).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

/// Validate that a backup is a complete database this build can safely open.
///
/// The connection is read-only so validation can never create a WAL file,
/// apply a migration, or otherwise mutate the backup being inspected.
pub(crate) fn validate_backup(path: &Path) -> Result<(), String> {
    let connection =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(db_error)?;
    let quick_check = connection
        .query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))
        .map_err(db_error)?;
    if quick_check != "ok" {
        return Err("backup integrity check failed".into());
    }
    let version = connection
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(db_error)?;
    if version != migrations::latest_version() {
        return Err("backup schema is incompatible with this version of Exec".into());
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

/// Create a separately validated recovery database from a backup.
///
/// Recovery never overwrites a database in place.  The caller receives a new,
/// self-contained SQLite file that can be inspected or selected before the
/// application opens it.  This deliberately avoids split-brain behavior with
/// a running Store and is portable across macOS and Windows rename semantics.
pub(crate) fn restore_backup_to(backup: &Path, destination: &Path) -> Result<(), String> {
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

        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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

fn sync_parent_directory(parent: Option<&Path>) {
    if let Some(parent) = parent {
        if let Ok(directory) = std::fs::File::open(parent) {
            let _ = directory.sync_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::migrations;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "exec-backup-{tag}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The drill: populate, back up, reopen the backup, and prove both the
    /// schema history and the rows survived without touching the live files.
    #[test]
    fn a_backup_reopens_at_the_same_schema_version_with_the_same_rows() {
        let dir = temp_dir("restore");
        let live = dir.join("exec.db");
        let restored_path = dir.join("restored.db");

        let store = Store::open(&live).unwrap();
        store.upsert_user(&crate::store::tests::user()).unwrap();
        store.backup_to(&restored_path).unwrap();

        let restored = Store::open(&restored_path).unwrap();
        let connection = restored.connection.lock().unwrap();
        let version: i64 = connection
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let users: i64 = connection
            .query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))
            .unwrap();
        let violations: i64 = connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();

        assert_eq!(version, migrations::latest_version());
        assert_eq!(users, 1, "backup must contain rows committed before it ran");
        assert_eq!(violations, 0);

        drop(connection);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A WAL database whose commits have not been checkpointed is the exact
    /// case where a naive file copy loses data. The backup path must not.
    #[test]
    fn a_backup_captures_commits_still_living_in_the_write_ahead_log() {
        let dir = temp_dir("wal");
        let live = dir.join("exec.db");
        let backup_path = dir.join("backup.db");

        let store = Store::open(&live).unwrap();
        store.upsert_user(&crate::store::tests::user()).unwrap();

        let naive_copy = dir.join("naive.db");
        std::fs::copy(&live, &naive_copy).unwrap();
        store.backup_to(&backup_path).unwrap();

        let naive = Store::open(&naive_copy).unwrap();
        let naive_users: i64 = naive
            .connection
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))
            .unwrap();
        let backed_up = Store::open(&backup_path).unwrap();
        let backed_up_users: i64 = backed_up
            .connection
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))
            .unwrap();

        assert_eq!(
            naive_users, 0,
            "sanity: a bare .db copy is expected to miss uncheckpointed commits"
        );
        assert_eq!(
            backed_up_users, 1,
            "VACUUM INTO must capture committed WAL content"
        );

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_backup_never_overwrites_an_existing_file() {
        let dir = temp_dir("overwrite");
        let store = Store::open(&dir.join("exec.db")).unwrap();
        let destination = dir.join("backup.db");
        store.backup_to(&destination).unwrap();

        let error = store
            .backup_to(&destination)
            .expect_err("a second backup to the same path must fail");

        assert!(
            error.contains("already exists"),
            "unexpected error: {error}"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn scheduled_backup_completes_validation_and_restore_drill() {
        let dir = temp_dir("scheduled-validation");
        let backup_root = dir.join("backups");
        let store = Store::open(&dir.join("exec.db")).unwrap();

        create_scheduled_backup(&store, &backup_root).unwrap();

        let backups = std::fs::read_dir(&backup_root)
            .unwrap()
            .flatten()
            .map(|entry| entry.path())
            .collect::<Vec<_>>();
        assert_eq!(backups.len(), 1);
        validate_backup(&backups[0]).unwrap();
        assert!(!backups
            .iter()
            .any(|path| path.to_string_lossy().contains("restore-drill")));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A crash mid-backup must not leave a truncated file that a restore would
    /// happily open.
    #[test]
    fn a_leftover_partial_file_is_never_mistaken_for_a_backup() {
        let dir = temp_dir("partial");
        let store = Store::open(&dir.join("exec.db")).unwrap();
        let destination = dir.join("backup.db");
        std::fs::write(destination.with_extension("db.partial"), b"garbage").unwrap();

        store.backup_to(&destination).unwrap();

        assert!(
            !destination.with_extension("db.partial").exists(),
            "staging file must be consumed by the rename"
        );
        let restored = Store::open(&destination).unwrap();
        let users: i64 = restored
            .connection
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))
            .unwrap();
        assert_eq!(users, 0);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_recovery_copy_is_validated_before_the_live_store_can_open_it() {
        let dir = temp_dir("recovery-copy");
        let live = dir.join("exec.db");
        let backup = dir.join("backup.db");
        let recovery = dir.join("recovery.db");
        let store = Store::open(&live).unwrap();
        store.upsert_user(&crate::store::tests::user()).unwrap();
        store.backup_to(&backup).unwrap();

        restore_backup_to(&backup, &recovery).unwrap();
        validate_backup(&recovery).unwrap();
        let restored = Store::open(&recovery).unwrap();
        let users: i64 = restored
            .connection
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))
            .unwrap();
        assert_eq!(users, 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn recovery_refuses_an_invalid_backup_without_creating_a_destination() {
        let dir = temp_dir("invalid-recovery");
        let invalid = dir.join("invalid.db");
        let recovery = dir.join("recovery.db");
        std::fs::write(&invalid, b"not sqlite").unwrap();

        assert!(restore_backup_to(&invalid, &recovery).is_err());
        assert!(!recovery.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn retention_keeps_seven_recent_and_four_older_weekly_backups() {
        let dir = temp_dir("retention");
        for day in [
            "2026-09-05",
            "2026-09-04",
            "2026-09-03",
            "2026-09-02",
            "2026-09-01",
            "2026-08-31",
            "2026-08-30",
            "2026-08-23",
            "2026-08-16",
            "2026-08-09",
            "2026-08-02",
            "2026-07-26",
            "2026-07-19",
        ] {
            std::fs::write(dir.join(format!("exec-{day}-120000.db")), b"backup").unwrap();
        }
        std::fs::write(dir.join("keep-me.txt"), b"unrecognized").unwrap();

        retire_stale_backups(&dir).unwrap();

        let backup_count = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|entry| entry.path().extension().is_some_and(|value| value == "db"))
            .count();
        assert_eq!(
            backup_count,
            DAILY_BACKUP_RETENTION + WEEKLY_BACKUP_RETENTION
        );
        assert!(dir.join("keep-me.txt").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
