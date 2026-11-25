use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use super::{create_scheduled_backup, current_backup, run_scheduled_backup, BackupActivityProbe};
use crate::store::backup::preferences::BackupPreferences;
use crate::store::backup::scheduled_tests::user_count;
use crate::store::backup::validation::validate_backup;
use crate::store::Store;

struct Idle;

impl BackupActivityProbe for Idle {
    fn backup_is_safe(&self) -> bool {
        true
    }
}

struct OneAttempt(AtomicBool);

impl BackupActivityProbe for OneAttempt {
    fn backup_is_safe(&self) -> bool {
        self.0.swap(false, Ordering::AcqRel)
    }
}

fn active() -> BackupPreferences {
    BackupPreferences {
        enabled: true,
        ..BackupPreferences::default()
    }
}

#[test]
fn disabling_during_snapshot_discards_the_candidate() {
    change_preference_during_snapshot(&[BackupPreferences::default()]);
}

#[test]
fn extending_interval_during_snapshot_discards_the_candidate() {
    change_preference_during_snapshot(&[BackupPreferences {
        enabled: true,
        interval_days: 90.try_into().unwrap(),
    }]);
}

#[test]
fn toggling_off_and_back_on_during_snapshot_invalidates_the_candidate() {
    change_preference_during_snapshot(&[BackupPreferences::default(), active()]);
}

fn change_preference_during_snapshot(updates: &[BackupPreferences]) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("backups");
    let current = current_backup(&root);
    let store = Arc::new(Store::open_in_memory().unwrap());
    create_scheduled_backup(&store, &root).unwrap();
    fs::File::open(&current)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(45 * 24 * 60 * 60))
        .unwrap();
    store.upsert_user(&crate::store::tests::user()).unwrap();
    let writer = store.lock_connection().unwrap();
    let (preference, enabled) = tokio::sync::watch::channel(active());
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
                Arc::new(OneAttempt(AtomicBool::new(true))),
                enabled,
            ));
    });
    let deadline = Instant::now() + Duration::from_secs(5);
    while !staged.exists() {
        assert!(Instant::now() < deadline, "snapshot did not reach staging");
        std::thread::sleep(Duration::from_millis(5));
    }

    for next in updates {
        preference.send(*next).unwrap();
    }
    drop(writer);
    let deadline = Instant::now() + Duration::from_secs(5);
    while staged.exists() {
        assert!(Instant::now() < deadline, "snapshot did not leave staging");
        std::thread::sleep(Duration::from_millis(5));
    }
    drop(preference);
    worker.join().unwrap();

    assert!(!staged.exists());
    validate_backup(&current).unwrap();
    assert_eq!(user_count(&current), 0);
}

#[tokio::test]
async fn scheduler_waits_for_opt_in_and_stops_when_preference_owner_exits() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("backups");
    let store = Arc::new(Store::open(&dir.path().join("live.sqlite3")).unwrap());
    let (preference, enabled) = tokio::sync::watch::channel(BackupPreferences::default());
    let worker = tokio::spawn(run_scheduled_backup(
        store,
        root.clone(),
        Arc::new(Idle),
        enabled,
    ));
    tokio::task::yield_now().await;
    assert!(!root.exists());

    preference.send(active()).unwrap();
    let current = current_backup(&root);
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
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("backups");
    let stale_staging = root.join(".exec-current-staging");
    fs::create_dir_all(&stale_staging).unwrap();
    fs::write(stale_staging.join("checkpoint.db"), b"interrupted").unwrap();
    let export = root.join("user-export.db");
    fs::write(&export, b"preserve").unwrap();
    let store = Arc::new(Store::open(&dir.path().join("live.sqlite3")).unwrap());
    let (preference, enabled) = tokio::sync::watch::channel(BackupPreferences::default());
    drop(preference);

    tokio::time::timeout(
        Duration::from_secs(5),
        run_scheduled_backup(store, root.clone(), Arc::new(Idle), enabled),
    )
    .await
    .unwrap();

    assert!(!stale_staging.exists());
    assert!(!current_backup(&root).exists());
    assert_eq!(fs::read(export).unwrap(), b"preserve");
}
