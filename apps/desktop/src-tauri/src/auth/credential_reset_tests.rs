use super::{ClientTokenCache, Root, HOST};
use sha2::{Digest, Sha256};
use std::os::unix::fs::{symlink, PermissionsExt};

fn reset(defect: &str) {
    let root = Root::new();
    ClientTokenCache::new(Some(root.0.clone()))
        .save(HOST, "old-client".into())
        .unwrap();
    let leaf = root
        .0
        .join(format!("{:x}", Sha256::digest(HOST.as_bytes())))
        .join("clerk-client.json");
    let target = root.0.join("outside-target");
    let before = std::fs::read(&leaf).unwrap();
    match defect {
        "mode" => std::fs::set_permissions(&leaf, std::fs::Permissions::from_mode(0o644)).unwrap(),
        "hardlink" => std::fs::hard_link(&leaf, &target).unwrap(),
        "symlink" => {
            std::fs::write(&target, &before).unwrap();
            std::fs::remove_file(&leaf).unwrap();
            symlink(&target, &leaf).unwrap();
        }
        "oversize" => std::fs::write(&leaf, vec![b'x'; 72 * 1024 + 1]).unwrap(),
        _ => unreachable!(),
    }
    let cache = ClientTokenCache::new(Some(root.0.clone()));
    assert_eq!(cache.get(HOST), Err("auth_storage_invalid".into()));
    assert!(cache.save(HOST, "automatic-response".into()).is_err());
    assert!(std::fs::symlink_metadata(&leaf).is_ok());

    cache
        .clear(Some(HOST))
        .expect("explicit reset must repair unsafe credential leaves");

    assert!(std::fs::symlink_metadata(&leaf).is_err());
    assert_eq!(
        ClientTokenCache::new(Some(root.0.clone()))
            .get(HOST)
            .unwrap(),
        None
    );
    if matches!(defect, "hardlink" | "symlink") {
        assert_eq!(
            std::fs::read(&target).unwrap(),
            before,
            "reset must not modify the other name or symlink target"
        );
    }
    cache.save(HOST, "fresh-client".into()).unwrap();
    assert_eq!(
        ClientTokenCache::new(Some(root.0.clone()))
            .get(HOST)
            .unwrap()
            .as_deref(),
        Some("fresh-client")
    );
}

#[test]
fn explicit_reset_repairs_loose_credential_permissions() {
    reset("mode");
}
#[test]
fn explicit_reset_removes_only_the_credential_hardlink() {
    reset("hardlink");
}
#[test]
fn explicit_reset_removes_only_the_credential_symlink() {
    reset("symlink");
}
#[test]
fn explicit_reset_repairs_an_oversized_credential() {
    reset("oversize");
}

#[test]
fn credential_read_save_and_reset_repair_loose_lock_permissions() {
    let root = Root::new();
    ClientTokenCache::new(Some(root.0.clone()))
        .save(HOST, "old-client".into())
        .unwrap();
    let lock = root
        .0
        .join(format!("{:x}", Sha256::digest(HOST.as_bytes())))
        .join("client.lock");
    let loosen = || {
        std::fs::set_permissions(&lock, std::fs::Permissions::from_mode(0o644)).unwrap();
    };
    let cache = ClientTokenCache::new(Some(root.0.clone()));
    loosen();
    assert_eq!(cache.get(HOST).unwrap().as_deref(), Some("old-client"));
    loosen();
    cache.save(HOST, "fresh-client".into()).unwrap();
    loosen();
    cache.clear(Some(HOST)).unwrap();
    assert_eq!(
        std::fs::metadata(&lock).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(
        ClientTokenCache::new(Some(root.0.clone()))
            .get(HOST)
            .unwrap(),
        None
    );
}
