use super::persisted::PersistedAccount;
use exec_domain::auth_session::AccountLease;
use std::os::unix::fs::PermissionsExt;

#[test]
fn a_native_account_restores_from_private_disk_without_keychain() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path().canonicalize().unwrap();
    for (name, bytes) in [
        ("active-account.epoch", "7"),
        (
            "active-account.json",
            r#"{"version":1,"epoch":7,"user_id":"user-file"}"#,
        ),
    ] {
        let path = root.join(name);
        std::fs::write(&path, bytes).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    assert_eq!(
        PersistedAccount::open(&root).read(),
        Ok(Some(AccountLease {
            user_id: "user-file".into(),
            epoch: 7
        }))
    );
}

#[test]
fn a_symlinked_account_root_cannot_publish_into_another_directory() {
    use super::persisted::MemoryRecords;
    use std::sync::Arc;
    let parent = tempfile::tempdir().unwrap();
    let parent = parent.path().canonicalize().unwrap();
    let target = parent.join("target");
    std::fs::create_dir(&target).unwrap();
    let alias = parent.join("alias");
    std::os::unix::fs::symlink(&target, &alias).unwrap();
    let source = PersistedAccount::with_store(&alias, Arc::new(MemoryRecords::default()));
    assert!(source.publish(Some("user-file")).is_err());
    assert!(!target.join("active-account.epoch").exists());
}

#[test]
fn a_sign_in_read_failure_preserves_the_existing_durable_epoch() {
    use super::{fence, persisted::MemoryRecords};
    use std::sync::{atomic::Ordering, Arc};
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let records = Arc::new(MemoryRecords::default());
    let source = PersistedAccount::with_store(&root, records.clone());
    source.publish(Some("user-1")).unwrap();
    let previous = fence::read(&root).unwrap();
    records.locked.store(true, Ordering::SeqCst);
    assert!(source.publish(Some("user-2")).is_err());
    assert_eq!(fence::read(&root), Ok(previous));
}

#[test]
fn explicit_sign_out_replaces_malformed_account_with_a_durable_tombstone() {
    use super::{fence, private_file::PrivateDirectory};
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let source = PersistedAccount::open(&root);
    source.publish(Some("user-1")).unwrap();
    let previous = fence::read(&root).unwrap();
    PrivateDirectory::open(&root)
        .unwrap()
        .write("active-account.json", b"{malformed", 1024)
        .unwrap();

    source.publish(None).unwrap();

    assert!(fence::read(&root).unwrap() > previous);
    assert_eq!(PersistedAccount::open(&root).read(), Ok(None));
}

#[test]
fn explicit_sign_out_does_not_trust_an_out_of_range_record_epoch() {
    use super::{fence, private_file::PrivateDirectory};
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let source = PersistedAccount::open(&root);
    source.publish(Some("user-1")).unwrap();
    let previous = fence::read(&root).unwrap();
    PrivateDirectory::open(&root)
        .unwrap()
        .write(
            "active-account.json",
            br#"{"version":1,"epoch":18446744073709551615,"user_id":"user-1"}"#,
            1024,
        )
        .unwrap();

    source.publish(None).unwrap();

    assert!(fence::read(&root).unwrap() > previous);
    assert_eq!(PersistedAccount::open(&root).read(), Ok(None));
}

#[test]
fn a_trusted_record_at_the_epoch_limit_keeps_reset_denied() {
    use super::{fence, private_file::PrivateDirectory};
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let source = PersistedAccount::open(&root);
    source.publish(Some("user-1")).unwrap();
    let previous = fence::read(&root).unwrap();
    PrivateDirectory::open(&root)
        .unwrap()
        .write(
            "active-account.json",
            br#"{"version":1,"epoch":9223372036854775807,"user_id":"user-1"}"#,
            1024,
        )
        .unwrap();

    assert_eq!(
        source.publish(None),
        Err(exec_domain::auth_session::AccountError::Invalid)
    );

    assert_eq!(fence::read(&root).unwrap(), previous);
    assert!(PersistedAccount::open(&root).read().is_err());
}
