use std::fs;
use std::path::Path;

use super::retire_stale_backups;
use super::scheduling::{create_scheduled_backup, run_scheduled_backup, BackupActivityProbe};
use super::snapshot::StagedBackup;
use super::validation::validate_backup;
use crate::store::Store;

const CURRENT: &str = "exec-current.db";

fn user_count(path: &Path) -> i64 {
    rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap()
        .query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))
        .unwrap()
}

fn make_due(path: &Path) {
    fs::File::open(path)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH)
        .unwrap();
}

#[test]
fn scheduled_backup_replaces_one_checkpoint_and_preserves_legacy_points() {
    let dir = tempfile::tempdir().unwrap();
    let live = dir.path().join("live.sqlite3");
    let root = dir.path().join("backups");
    let legacy = root.join("exec-2026-11-24-100000.db");
    let current = root.join(CURRENT);
    let store = Store::open(&live).unwrap();
    store.backup_to(&legacy).unwrap();

    create_scheduled_backup(&store, &root).unwrap();
    validate_backup(&current).expect("a legacy backup cannot suppress the managed checkpoint");
    assert_eq!(user_count(&current), 0);
    make_due(&current);
    store.upsert_user(&crate::store::tests::user()).unwrap();

    create_scheduled_backup(&store, &root).unwrap();

    validate_backup(&current).unwrap();
    assert_eq!(user_count(&current), 1, "include a commit still in the WAL");
    assert_eq!(user_count(&legacy), 0);
    assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
}

#[test]
fn failed_validation_leaves_the_existing_checkpoint_readable() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("backups");
    let store = Store::open(&dir.path().join("live.sqlite3")).unwrap();
    create_scheduled_backup(&store, &root).unwrap();
    let current = root.join(CURRENT);
    make_due(&current);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO schema_migrations SELECT MAX(version) + 1, 0 FROM schema_migrations",
            [],
        )
        .unwrap();

    assert!(create_scheduled_backup(&store, &root).is_err());
    validate_backup(&current).unwrap();
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
}

#[test]
fn failed_wal_clone_falls_back_to_a_consistent_portable_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("backups");
    let store = Store::open(&dir.path().join("live.sqlite3")).unwrap();
    store.upsert_user(&crate::store::tests::user()).unwrap();
    let staging = StagedBackup::new(&root).unwrap();
    staging
        .write_and_validate_with(&store, |candidate| {
            store.clone_backup_candidate_with(candidate, |source, destination| {
                if source.ends_with("live.sqlite3") {
                    fs::copy(source, destination)?;
                    return Ok(());
                }
                Err(std::io::ErrorKind::Unsupported.into())
            })
        })
        .unwrap();

    let current = root.join(CURRENT);
    staging.publish(&current).unwrap();
    validate_backup(&current).unwrap();
    assert_eq!(user_count(&current), 1);
}

#[test]
fn full_volume_during_wal_clone_keeps_the_previous_checkpoint() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("backups");
    let store = Store::open(&dir.path().join("live.sqlite3")).unwrap();
    create_scheduled_backup(&store, &root).unwrap();
    store.upsert_user(&crate::store::tests::user()).unwrap();
    let staging = StagedBackup::new(&root).unwrap();
    let simulated_error = std::io::Error::from(std::io::ErrorKind::StorageFull);

    let error = staging
        .write_and_validate_with(&store, |candidate| {
            store.clone_backup_candidate_with(candidate, |source, destination| {
                if source.ends_with("live.sqlite3") {
                    fs::copy(source, destination)?;
                    return Ok(());
                }
                Err(std::io::ErrorKind::StorageFull.into())
            })
        })
        .expect_err("disk full must not start a larger portable copy");
    assert_eq!(error, simulated_error.to_string());
    drop(staging);

    let current = root.join(CURRENT);
    validate_backup(&current).unwrap();
    assert_eq!(user_count(&current), 0);
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
}

#[test]
fn reclaim_removes_only_dated_automatic_backups() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("backups");
    let store = Store::open(&dir.path().join("live.sqlite3")).unwrap();
    let legacy = root.join("exec-2026-11-22-100000.db");
    let current = root.join(CURRENT);
    let export = root.join("exec-user-export.db");
    let migration_safety = root.join("exec.sqlite3.pre-v39");
    let invalid_date = root.join("exec-2026-02-30-100000.db");
    let directory = root.join("exec-2026-11-20-100000.db");
    store.backup_to(&legacy).unwrap();
    create_scheduled_backup(&store, &root).unwrap();
    for path in [&export, &migration_safety, &invalid_date] {
        fs::write(path, b"preserve").unwrap();
    }
    fs::create_dir(&directory).unwrap();
    #[cfg(unix)]
    let link = {
        let redirected_root = dir.path().join("redirected-backups");
        std::os::unix::fs::symlink(&root, &redirected_root).unwrap();
        assert!(retire_stale_backups(&redirected_root).is_err());
        assert!(legacy.exists());
        let link = root.join("exec-2026-11-21-100000.db");
        std::os::unix::fs::symlink(&export, &link).unwrap();
        link
    };

    retire_stale_backups(&root).unwrap();
    retire_stale_backups(&root).unwrap();

    assert!(!legacy.exists());
    validate_backup(&current).unwrap();
    for path in [&export, &migration_safety, &invalid_date] {
        assert_eq!(fs::read(path).unwrap(), b"preserve");
    }
    assert!(directory.is_dir());
    #[cfg(unix)]
    assert!(link.is_symlink());
}

#[test]
fn reclaim_removes_obsolete_backups_without_a_current_checkpoint() {
    let dir = tempfile::tempdir().unwrap();
    let older_schema = dir.path().join("exec-2026-11-20-100000.db");
    let unreadable = dir.path().join("exec-2026-11-23-100000.db");
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("src/store/fixtures/preserve_v38.sqlite3");
    fs::copy(fixture, &older_schema).unwrap();
    fs::write(&unreadable, b"unreadable backup").unwrap();

    retire_stale_backups(dir.path()).unwrap();

    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

struct Idle;

impl BackupActivityProbe for Idle {
    fn backup_is_safe(&self) -> bool {
        true
    }
}

#[test]
fn disabling_during_snapshot_discards_the_candidate() {
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("backups");
    let current = root.join(CURRENT);
    let store = Arc::new(Store::open_in_memory().unwrap());
    create_scheduled_backup(&store, &root).unwrap();
    make_due(&current);
    store.upsert_user(&crate::store::tests::user()).unwrap();
    let writer = store.lock_connection().unwrap();
    let (preference, enabled) = tokio::sync::watch::channel(true);
    let staged = root.join(".exec-current-staging");
    let worker_store = store.clone();
    let worker_root = root.clone();
    let worker = std::thread::spawn(move || {
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
            .block_on(run_scheduled_backup(
                worker_store,
                worker_root,
                Arc::new(Idle),
                enabled,
            ));
    });
    let deadline = Instant::now() + Duration::from_secs(5);
    while !staged.exists() {
        assert!(Instant::now() < deadline, "snapshot did not reach staging");
        std::thread::sleep(Duration::from_millis(5));
    }

    preference.send(false).unwrap();
    drop(preference);
    drop(writer);
    worker.join().unwrap();

    assert!(!staged.exists());
    validate_backup(&current).unwrap();
    assert_eq!(user_count(&current), 0);
}

#[tokio::test]
async fn scheduler_waits_for_opt_in_and_stops_when_preference_owner_exits() {
    use std::sync::Arc;
    use std::time::Duration;

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("backups");
    let store = Arc::new(Store::open(&dir.path().join("live.sqlite3")).unwrap());
    let (preference, enabled) = tokio::sync::watch::channel(false);
    let worker = tokio::spawn(run_scheduled_backup(
        store,
        root.clone(),
        Arc::new(Idle),
        enabled,
    ));
    tokio::task::yield_now().await;
    assert!(!root.exists());

    preference.send(true).unwrap();
    let current = root.join(CURRENT);
    tokio::time::timeout(Duration::from_secs(5), async {
        while !current.exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    validate_backup(&current).unwrap();
    drop(preference);
    tokio::time::timeout(Duration::from_secs(5), worker)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn disabled_scheduler_discards_only_its_interrupted_candidate() {
    use std::sync::Arc;
    use std::time::Duration;

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("backups");
    let stale_staging = root.join(".exec-current-staging");
    fs::create_dir_all(&stale_staging).unwrap();
    fs::write(stale_staging.join("checkpoint.db"), b"interrupted").unwrap();
    let export = root.join("user-export.db");
    fs::write(&export, b"preserve").unwrap();
    let store = Arc::new(Store::open(&dir.path().join("live.sqlite3")).unwrap());
    let (preference, enabled) = tokio::sync::watch::channel(false);
    drop(preference);

    tokio::time::timeout(
        Duration::from_secs(5),
        run_scheduled_backup(store, root.clone(), Arc::new(Idle), enabled),
    )
    .await
    .unwrap();

    assert!(!stale_staging.exists());
    assert!(!root.join(CURRENT).exists());
    assert_eq!(fs::read(export).unwrap(), b"preserve");
}
