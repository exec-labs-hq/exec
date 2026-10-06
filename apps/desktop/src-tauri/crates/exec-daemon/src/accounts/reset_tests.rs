use super::{fence, persisted::PersistedAccount};
use std::os::unix::fs::{symlink, PermissionsExt};

#[test]
fn account_publication_and_logout_repair_loose_lock_permissions() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let source = PersistedAccount::open(&root);
    source.publish(Some("user-1")).unwrap();
    let previous = source.read().unwrap().unwrap().epoch;
    let lock = root.join("active-account.lock");
    let loosen = || {
        std::fs::set_permissions(&lock, std::fs::Permissions::from_mode(0o644)).unwrap();
    };
    loosen();
    source.publish(Some("user-2")).unwrap();
    loosen();
    source.publish(None).unwrap();
    assert_eq!(source.read(), Ok(None));
    assert!(fence::read(&root).unwrap() > previous);
    assert_eq!(
        std::fs::metadata(&lock).unwrap().permissions().mode() & 0o777,
        0o600
    );
}

fn reset_account_leaf(defect: &str) {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let source = PersistedAccount::open(&root);
    source.publish(Some("user-1")).unwrap();
    let previous = fence::read(&root).unwrap();
    let leaf = root.join("active-account.json");
    let target = root.join("outside-target");
    let before = std::fs::read(&leaf).unwrap();
    match defect {
        "mode" => std::fs::set_permissions(&leaf, std::fs::Permissions::from_mode(0o644)).unwrap(),
        "hardlink" => std::fs::hard_link(&leaf, &target).unwrap(),
        "symlink" => {
            std::fs::write(&target, &before).unwrap();
            std::fs::remove_file(&leaf).unwrap();
            symlink(&target, &leaf).unwrap();
        }
        "oversize" => std::fs::write(&leaf, vec![b'x'; 1025]).unwrap(),
        _ => unreachable!(),
    }
    assert!(source.read().is_err());
    assert!(source.publish(Some("user-2")).is_err());
    assert_eq!(fence::read(&root).unwrap(), previous);

    source
        .publish(None)
        .expect("logout must repair unsafe account leaves");

    assert_eq!(PersistedAccount::open(&root).read(), Ok(None));
    assert!(fence::read(&root).unwrap() > previous);
    if matches!(defect, "hardlink" | "symlink") {
        assert_eq!(std::fs::read(&target).unwrap(), before);
    }
    source.publish(Some("user-1")).unwrap();
    assert_ne!(source.read().unwrap().unwrap().epoch, previous);
}

#[test]
fn explicit_logout_repairs_loose_account_permissions() {
    reset_account_leaf("mode");
}
#[test]
fn explicit_logout_removes_only_the_account_hardlink() {
    reset_account_leaf("hardlink");
}
#[test]
fn explicit_logout_removes_only_the_account_symlink() {
    reset_account_leaf("symlink");
}
#[test]
fn explicit_logout_repairs_an_oversized_account() {
    reset_account_leaf("oversize");
}

#[test]
fn explicit_logout_repairs_invalid_epoch_without_reusing_a_future_record_epoch() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let source = PersistedAccount::open(&root);
    source.publish(Some("user-1")).unwrap();
    let previous = chrono::Utc::now().timestamp_millis() as u64 + 60_000;
    super::private_file::PrivateDirectory::open(&root)
        .unwrap()
        .write(
            "active-account.json",
            serde_json::to_vec(&super::Record {
                version: 1,
                epoch: previous,
                user_id: Some("user-1".into()),
            })
            .unwrap()
            .as_slice(),
            1024,
        )
        .unwrap();
    std::fs::write(root.join("active-account.epoch"), "invalid").unwrap();
    assert!(source.publish(Some("user-2")).is_err());

    source
        .publish(None)
        .expect("explicit logout must replace an invalid epoch");

    assert!(fence::read(&root).unwrap() > previous);
    assert_eq!(source.read(), Ok(None));
    source.publish(Some("user-1")).unwrap();
    assert!(source.read().unwrap().unwrap().epoch > previous);
}

#[test]
fn explicit_logout_advances_past_both_valid_mismatched_epoch_floors() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let source = PersistedAccount::open(&root);
    source.publish(Some("user-1")).unwrap();
    let historical = chrono::Utc::now().timestamp_millis() as u64 + 60_000;
    let directory = super::private_file::PrivateDirectory::open(&root).unwrap();
    directory
        .write(
            "active-account.json",
            &serde_json::to_vec(&super::Record {
                version: 1,
                epoch: historical,
                user_id: Some("user-1".into()),
            })
            .unwrap(),
            1024,
        )
        .unwrap();
    fence::write(&root, historical - 2).unwrap();
    assert!(source.read().is_err());

    source.publish(None).unwrap();

    assert!(fence::read(&root).unwrap() > historical);
    assert_eq!(source.read(), Ok(None));
    source.publish(Some("user-1")).unwrap();
    assert!(source.read().unwrap().unwrap().epoch > historical);
}

fn reset_epoch_leaf(defect: &str) {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let source = PersistedAccount::open(&root);
    source.publish(Some("user-1")).unwrap();
    let previous = source.read().unwrap().unwrap().epoch;
    let leaf = root.join("active-account.epoch");
    let target = root.join("outside-target");
    let before = std::fs::read(&leaf).unwrap();
    match defect {
        "mode" => std::fs::set_permissions(&leaf, std::fs::Permissions::from_mode(0o644)).unwrap(),
        "hardlink" => std::fs::hard_link(&leaf, &target).unwrap(),
        "symlink" => {
            std::fs::write(&target, &before).unwrap();
            std::fs::remove_file(&leaf).unwrap();
            symlink(&target, &leaf).unwrap();
        }
        "oversize" => std::fs::write(&leaf, vec![b'x'; 33]).unwrap(),
        _ => unreachable!(),
    }
    assert!(source.read().is_err());
    assert!(source.publish(Some("user-2")).is_err());

    source
        .publish(None)
        .expect("logout must repair an unsafe epoch leaf from the safe account floor");

    assert_eq!(source.read(), Ok(None));
    assert!(fence::read(&root).unwrap() > previous);
    if matches!(defect, "hardlink" | "symlink") {
        assert_eq!(std::fs::read(&target).unwrap(), before);
    }
    source.publish(Some("user-1")).unwrap();
    assert!(source.read().unwrap().unwrap().epoch > previous);
}

#[test]
fn explicit_logout_repairs_loose_epoch_permissions() {
    reset_epoch_leaf("mode");
}
#[test]
fn explicit_logout_removes_only_the_epoch_hardlink() {
    reset_epoch_leaf("hardlink");
}
#[test]
fn explicit_logout_removes_only_the_epoch_symlink() {
    reset_epoch_leaf("symlink");
}
#[test]
fn explicit_logout_repairs_an_oversized_epoch() {
    reset_epoch_leaf("oversize");
}

#[test]
fn reset_without_any_trusted_epoch_floor_preserves_the_denial() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let source = PersistedAccount::open(&root);
    source.publish(Some("user-1")).unwrap();
    for leaf in ["active-account.epoch", "active-account.json"] {
        std::fs::write(root.join(leaf), "invalid").unwrap();
    }
    assert_eq!(
        source.publish(None),
        Err(exec_domain::auth_session::AccountError::Invalid)
    );
    for leaf in ["active-account.epoch", "active-account.json"] {
        assert_eq!(std::fs::read(root.join(leaf)).unwrap(), b"invalid");
    }
    assert!(source.read().is_err());
}
