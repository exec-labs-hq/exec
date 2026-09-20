use super::super::Store;
use super::pre_v39::create_pre_v39_backup;
use super::retention::{DAILY_BACKUP_RETENTION, WEEKLY_BACKUP_RETENTION};
use super::scheduling::create_scheduled_backup;
use super::{restore_backup_to, retire_stale_backups, validate_backup};
use crate::store::migrations;
use std::path::{Path, PathBuf};

fn temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "exec-backup-{tag}-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn v38_database(dir: &Path) -> PathBuf {
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("src/store/fixtures/preserve_v38.sqlite3");
    let database = dir.join("exec.db");
    std::fs::copy(fixture, &database).unwrap();
    database
}

fn schema_version(path: &Path) -> i64 {
    rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap()
        .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
            row.get(0)
        })
        .unwrap()
}

#[test]
fn backup_failure_aborts_migration() {
    let dir = temp_dir("pre-v39-failure");
    let database = v38_database(&dir);

    let worktree = dir.join("worktree");
    std::fs::create_dir_all(worktree.join(".exec")).unwrap();
    std::fs::write(worktree.join(".exec/brief.md"), "durable intent").unwrap();
    let blocked_parent = dir.join("not-a-directory");
    std::fs::write(&blocked_parent, "block archive creation").unwrap();

    let archive_failure = create_pre_v39_backup(
        &database,
        &dir.join("exec.sqlite3.pre-v39"),
        &blocked_parent.join(".exec.pre-v39.tar"),
        &[worktree],
    );

    assert!(
        archive_failure.is_err(),
        "an archive failure must abort before migration"
    );
    assert!(!blocked_parent.join(".exec.pre-v39.tar").exists());
    assert_eq!(schema_version(&database), 38, "the source must not migrate");

    let blocked_database_parent = dir.join("not-a-directory-either");
    std::fs::write(&blocked_database_parent, "block database backup creation").unwrap();
    let database_failure = create_pre_v39_backup(
        &database,
        &blocked_database_parent.join("exec.sqlite3.pre-v39"),
        &dir.join(".exec.pre-v39.tar"),
        &[],
    );

    assert!(
        database_failure.is_err(),
        "a database backup failure must abort before migration"
    );
    assert!(!dir.join(".exec.pre-v39.tar").exists());
    assert_eq!(schema_version(&database), 38, "the source must not migrate");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn pre_v39_backup_preserves_database_and_exec_tree() {
    let dir = temp_dir("pre-v39-success");
    let database = v38_database(&dir);

    let worktree = dir.join("worktree");
    std::fs::create_dir_all(worktree.join(".exec/runs/run-1")).unwrap();
    std::fs::write(worktree.join(".exec/runs/run-1/report.md"), "report").unwrap();
    let backup = dir.join("exec.sqlite3.pre-v39");
    let archive = dir.join(".exec.pre-v39.tar");

    create_pre_v39_backup(&database, &backup, &archive, &[worktree]).unwrap();

    super::validation::validate_backup_at_version(&backup, 38).unwrap();
    let bytes = std::fs::read(&archive).unwrap();
    assert!(bytes
        .windows(b"runs/run-1/report.md".len())
        .any(|window| window == b"runs/run-1/report.md"));
    assert!(bytes.ends_with(&[0; 1024]));
    std::fs::remove_dir_all(dir).unwrap();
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
