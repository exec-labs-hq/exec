use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use super::OnboardingStore;

fn temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "exec-onboarding-store-{label}-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

#[test]
fn fresh_data_root_starts_unfinished_and_persists_across_reopen() {
    let dir = temp_dir("fresh");
    let store = OnboardingStore::open(&dir);

    assert_eq!(store.is_completed("user_osslocal"), Ok(false));
    assert_eq!(store.mark_done("user_osslocal"), Ok(true));
    assert_eq!(store.is_completed("user_osslocal"), Ok(true));
    assert_eq!(store.is_completed("user_other"), Ok(false));

    // Reopening from the same data root preserves completion.
    let reopened = OnboardingStore::open(&dir);
    assert_eq!(reopened.is_completed("user_osslocal"), Ok(true));
    assert_eq!(reopened.is_completed("user_other"), Ok(false));

    // Removing the file simulates a wiped data directory: onboarding runs again.
    fs::remove_file(dir.join("onboarding-state.json")).expect("remove state file");
    let after_reset = OnboardingStore::open(&dir);
    assert_eq!(after_reset.is_completed("user_osslocal"), Ok(false));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn mark_done_is_idempotent_and_rejects_invalid_account_ids() {
    let dir = temp_dir("idempotent");
    let store = OnboardingStore::open(&dir);

    assert_eq!(store.mark_done("user_osslocal"), Ok(true));
    assert_eq!(store.mark_done("user_osslocal"), Ok(true));

    assert!(store.is_completed("").is_err());
    assert!(store.is_completed("   ").is_err());
    assert!(store.is_completed("bad\nid").is_err());
    assert!(store.mark_done(&"a".repeat(200)).is_err());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn corrupt_or_oversized_file_is_quarantined_and_treated_as_unfinished() {
    let dir = temp_dir("corrupt");
    let path = dir.join("onboarding-state.json");
    fs::write(&path, "{ not valid json").expect("write corrupt file");

    let store = OnboardingStore::open(&dir);
    assert_eq!(store.is_completed("user_osslocal"), Ok(false));
    assert!(dir.join("onboarding-state.json.corrupt").exists());
    assert!(!path.exists());

    // Oversized file is also quarantined rather than read whole into memory.
    fs::write(&path, vec![b' '; 70 * 1024]).expect("write oversized file");
    let store2 = OnboardingStore::open(&dir);
    assert_eq!(store2.is_completed("user_osslocal"), Ok(false));
    assert!(dir.join("onboarding-state.json.corrupt").exists());

    let _ = fs::remove_dir_all(&dir);
}
