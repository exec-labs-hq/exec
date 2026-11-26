use super::errors_helper::import_error;
use super::*;
use crate::fs::commands::dialog::{
    clear_picked_folders, grant_picked_folder_for_test, grant_picked_motion_folder_for_test,
};
use std::path::Path;
use std::sync::{Arc, Mutex};

static PICKER_TEST_LOCK: Mutex<()> = Mutex::new(());

#[test]
fn slugs_are_safe_and_numbered() {
    let names: Vec<_> = candidates("  Hello, World!! ").take(2).collect();
    assert_eq!(names, ["hello-world", "hello-world-2"]);
    assert_eq!(candidates("!!!").next().as_deref(), Some("motion"));
    assert!(candidates(&"a".repeat(200)).nth(5).unwrap().len() <= 64);
}

#[test]
fn host_errors_never_show_paths() {
    let error = ServiceError::new("x", "Bad file /Users/a/b.mov", false);
    assert!(!sanitize(error, &[]).message.contains('/'));
}

#[test]
fn unsupported_import_returns_a_typed_recovery_reason() {
    let error = import_error(&json!({"kind":"error","reason":"scene_count"}));
    assert_eq!(error.code, "motion_import_scene_count");
    assert!(error.message.contains("multiple composition mounts"));

    let unsupported = import_error(&json!({"kind":"error","reason":"unsupported"}));
    assert_eq!(unsupported.code, "motion_import_unsupported");

    let missing = import_error(&json!({"kind":"error","reason":"missing"}));
    assert_eq!(missing.code, "motion_import_missing");

    let invalid = import_error(&json!({"kind":"error","reason":"invalid"}));
    assert_eq!(invalid.code, "motion_import_invalid");
}

#[test]
fn an_unpicked_folder_is_refused() {
    let _guard = PICKER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    clear_picked_folders();
    assert!(picked_source(Path::new("relative"), Some(1)).is_err());
    assert!(picked_source(Path::new("/definitely/not/picked"), Some(1)).is_err());
}

#[test]
fn picker_authority_is_scoped_by_purpose_and_epoch_and_cleared_on_logout() {
    let _guard = PICKER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    clear_picked_folders();
    let root = std::env::temp_dir().join(format!("exec-motion-pick-{}", uuid::Uuid::new_v4()));
    let motion_dir = root.join("scene");
    let export_dir = root.join("export");
    std::fs::create_dir_all(&motion_dir).unwrap();
    std::fs::create_dir_all(&export_dir).unwrap();

    // Unrelated export folder grant cannot authorize motion import.
    grant_picked_folder_for_test(&export_dir);
    assert!(picked_source(&export_dir, Some(10)).is_err());

    // Motion import grant for epoch 10 authorizes epoch 10, but refuses epoch 11.
    grant_picked_motion_folder_for_test(&motion_dir, Some(10));
    assert!(picked_source(&motion_dir, Some(10)).is_ok());
    assert!(picked_source(&motion_dir, Some(11)).is_err());

    // Clearing picked folders (on logout/account change) revokes the grant.
    clear_picked_folders();
    assert!(picked_source(&motion_dir, Some(10)).is_err());

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn stale_orphaned_stages_are_swept_while_fresh_stages_survive() {
    let raw_root = std::env::temp_dir().join(format!("exec-motion-stage-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&raw_root).unwrap();
    let root = raw_root.canonicalize().unwrap();

    let fresh = SettledStage::new(
        make_stage(&root).unwrap(),
        Arc::new(tokio::sync::Semaphore::new(1)),
    );
    let path = fresh.path().to_owned();
    assert!(path.exists());

    // Fresh stage is not removed by orphan sweep.
    sweep_orphaned_stages(&root);
    assert!(path.exists());

    drop(fresh);
    assert!(!path.exists());

    let _ = std::fs::remove_dir_all(&root);
}

fn age(path: &Path) {
    let old = std::time::SystemTime::now() - Duration::from_secs(3_600);
    std::fs::File::open(path)
        .unwrap()
        .set_modified(old)
        .unwrap();
}

#[test]
fn sweep_removes_only_old_owned_inactive_stages() {
    let raw_root = std::env::temp_dir().join(format!("exec-motion-sweep-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&raw_root).unwrap();
    let root = raw_root.canonicalize().unwrap();
    let crash = make_stage(&root).unwrap();
    let orphan = crash.path().to_owned();
    drop(crash);
    let active = SettledStage::new(
        make_stage(&root).unwrap(),
        Arc::new(tokio::sync::Semaphore::new(1)),
    );
    let live = active.path().to_owned();
    let backup = root.join(".motion-import-backup");
    std::fs::create_dir(&backup).unwrap();
    std::fs::write(backup.join("keep.txt"), b"mine").unwrap();
    let unmarked = root.join(uuid::Uuid::new_v4().simple().to_string());
    std::fs::create_dir(&unmarked).unwrap();
    for dir in [&orphan, &live, &backup, &unmarked] {
        age(dir);
    }

    sweep_orphaned_stages(&root);
    assert!(!orphan.exists(), "owned inactive orphan is removed");
    assert!(live.exists(), "a live stage survives");
    assert!(backup.join("keep.txt").exists(), "user directory survives");
    assert!(
        unmarked.exists(),
        "directory without the owner marker survives"
    );

    drop(active);
    let _ = std::fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn a_replaced_picked_directory_needs_a_fresh_grant() {
    let _guard = PICKER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    clear_picked_folders();
    let root = std::env::temp_dir().join(format!("exec-motion-swap-{}", uuid::Uuid::new_v4()));
    let picked = root.join("scene");
    std::fs::create_dir_all(&picked).unwrap();
    let picked = picked.canonicalize().unwrap();
    grant_picked_motion_folder_for_test(&picked, Some(3));
    let source = picked_source(&picked, Some(3)).unwrap();
    assert!(source.wire_identity().is_some());

    std::fs::rename(&picked, picked.with_file_name("moved")).unwrap();
    std::fs::create_dir(&picked).unwrap();
    assert!(picked_source(&picked, Some(3)).is_err());
    assert!(source.recheck().is_err());

    grant_picked_motion_folder_for_test(&picked, Some(3));
    assert!(picked_source(&picked, Some(3)).is_ok());
    clear_picked_folders();
    let _ = std::fs::remove_dir_all(&root);
}
