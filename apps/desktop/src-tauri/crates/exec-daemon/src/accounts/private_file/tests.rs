use super::{PrivateDirectory, PrivateFileError};
use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
use std::time::Duration;

fn root() -> (tempfile::TempDir, std::path::PathBuf) {
    let temporary = tempfile::tempdir().unwrap();
    let path = temporary.path().canonicalize().unwrap();
    (temporary, path)
}

#[test]
fn private_storage_roundtrips_with_owner_only_modes_and_durable_delete() {
    let (_temporary, root) = root();
    let path = root.join("auth").join("development");
    let directory = PrivateDirectory::open(&path).unwrap();
    assert_eq!(directory.read("client.json", 128), Ok(None));
    directory
        .write("client.json", b"fixture-token", 128)
        .unwrap();
    assert_eq!(
        directory.read("client.json", 128),
        Ok(Some(b"fixture-token".to_vec()))
    );
    assert_eq!(std::fs::metadata(&path).unwrap().mode() & 0o777, 0o700);
    assert_eq!(
        std::fs::metadata(path.join("client.json")).unwrap().mode() & 0o777,
        0o600
    );
    directory.delete("client.json").unwrap();
    assert_eq!(directory.read("client.json", 128), Ok(None));
}

#[test]
fn symlink_parents_and_credential_files_are_never_followed() {
    let (_temporary, root) = root();
    let target = root.join("external");
    std::fs::create_dir(&target).unwrap();
    symlink(&target, root.join("alias")).unwrap();
    assert!(matches!(
        PrivateDirectory::open(&root.join("alias").join("auth")),
        Err(PrivateFileError::Invalid)
    ));
    assert!(!target.join("auth").exists());
    let directory = PrivateDirectory::open(&root).unwrap();
    std::fs::write(target.join("token"), b"external-value").unwrap();
    symlink(target.join("token"), root.join("client.json")).unwrap();
    assert_eq!(
        directory.read("client.json", 128),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        directory.write("client.json", b"replacement", 128),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        directory.delete("client.json"),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        std::fs::read(target.join("token")).unwrap(),
        b"external-value"
    );
}

#[test]
fn loose_permissions_and_hardlinks_preserve_the_previous_file() {
    let (_temporary, root) = root();
    let directory = PrivateDirectory::open(&root).unwrap();
    directory.write("client.json", b"previous", 128).unwrap();
    std::fs::set_permissions(
        root.join("client.json"),
        std::fs::Permissions::from_mode(0o644),
    )
    .unwrap();
    assert_eq!(
        directory.read("client.json", 128),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        directory.write("client.json", b"next", 128),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        std::fs::read(root.join("client.json")).unwrap(),
        b"previous"
    );
    std::fs::set_permissions(
        root.join("client.json"),
        std::fs::Permissions::from_mode(0o600),
    )
    .unwrap();
    std::fs::hard_link(root.join("client.json"), root.join("duplicate")).unwrap();
    assert_eq!(
        directory.write("client.json", b"next", 128),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        directory.delete("client.json"),
        Err(PrivateFileError::Invalid)
    );
}

#[test]
fn size_and_name_bounds_cannot_replace_existing_credentials() {
    let (_temporary, root) = root();
    let directory = PrivateDirectory::open(&root).unwrap();
    directory.write("client.json", b"previous", 128).unwrap();
    assert_eq!(
        directory.write("client.json", b"too-large", 2),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        directory.read("client.json", 2),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        directory.write("../other", b"value", 128),
        Err(PrivateFileError::Invalid)
    );
    assert_eq!(
        directory.read("client.json", 128),
        Ok(Some(b"previous".to_vec()))
    );
}

#[test]
fn a_competing_lock_has_a_bounded_failure_and_recovers_on_release() {
    let (_temporary, root) = root();
    let first = PrivateDirectory::open(&root).unwrap();
    let second = PrivateDirectory::open(&root).unwrap();
    let held = first.lock("client.lock", Duration::ZERO).unwrap();
    assert!(matches!(
        second.lock("client.lock", Duration::ZERO),
        Err(PrivateFileError::Unavailable)
    ));
    drop(held);
    assert!(second.lock("client.lock", Duration::ZERO).is_ok());
}

#[test]
fn lock_permissions_are_repaired_without_replacing_the_locked_inode() {
    let (_temporary, root) = root();
    let directory = PrivateDirectory::open(&root).unwrap();
    let held = directory.lock("client.lock", Duration::ZERO).unwrap();
    let path = root.join("client.lock");
    let inode = std::fs::metadata(&path).unwrap().ino();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();

    assert!(matches!(
        directory.lock("client.lock", Duration::ZERO),
        Err(PrivateFileError::Unavailable)
    ));
    let repaired = std::fs::metadata(&path).unwrap();
    assert_eq!(repaired.mode() & 0o777, 0o600);
    assert_eq!(repaired.ino(), inode, "repair must preserve the held lock");
    drop(held);
    assert!(directory.lock("client.lock", Duration::ZERO).is_ok());
}

#[test]
fn lock_permissions_repair_never_changes_linked_or_nonempty_targets() {
    for defect in ["symlink", "hardlink", "nonempty"] {
        let (_temporary, root) = root();
        let directory = PrivateDirectory::open(&root).unwrap();
        let target = root.join("target");
        let bytes: &[u8] = if defect == "nonempty" {
            b"unexpected"
        } else {
            b""
        };
        std::fs::write(&target, bytes).unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o644)).unwrap();
        let name = match defect {
            "symlink" => {
                symlink(&target, root.join("client.lock")).unwrap();
                "client.lock"
            }
            "hardlink" => {
                std::fs::hard_link(&target, root.join("client.lock")).unwrap();
                "client.lock"
            }
            _ => "target",
        };
        assert!(matches!(
            directory.lock(name, Duration::ZERO),
            Err(PrivateFileError::Invalid)
        ));
        assert_eq!(std::fs::read(&target).unwrap(), bytes);
        assert_eq!(std::fs::metadata(&target).unwrap().mode() & 0o777, 0o644);
    }
}
