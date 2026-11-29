#![cfg(unix)]

use exec_runtime_metrics::write_private_atomic;
use std::fs;
use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};

const SENTINEL: &[u8] = b"unrelated private data";

#[test]
fn atomic_write_never_follows_a_preexisting_temporary_symlink() {
    let outer = tempfile::tempdir().unwrap();
    let directory = outer.path().join("metrics");
    fs::create_dir(&directory).unwrap();
    let outside = outer.path().join("outside");
    fs::write(&outside, SENTINEL).unwrap();
    fs::set_permissions(&outside, fs::Permissions::from_mode(0o640)).unwrap();
    symlink(&outside, directory.join("pending.tmp")).unwrap();

    let _ = write_private_atomic(&directory.join("pending.json"), b"replacement");

    assert_eq!(fs::read(&outside).unwrap(), SENTINEL);
    assert_eq!(fs::metadata(&outside).unwrap().mode() & 0o777, 0o640);
}

#[test]
fn atomic_write_never_truncates_a_preexisting_temporary_hardlink() {
    let outer = tempfile::tempdir().unwrap();
    let directory = outer.path().join("metrics");
    fs::create_dir(&directory).unwrap();
    let outside = outer.path().join("outside");
    fs::write(&outside, SENTINEL).unwrap();
    fs::hard_link(&outside, directory.join("pending.tmp")).unwrap();

    let _ = write_private_atomic(&directory.join("pending.json"), b"replacement");

    assert_eq!(fs::read(&outside).unwrap(), SENTINEL);
}

#[test]
fn atomic_write_never_reuses_another_writers_temporary_file() {
    let directory = tempfile::tempdir().unwrap();
    let temporary = directory.path().join("pending.tmp");
    fs::write(&temporary, SENTINEL).unwrap();
    let inode = fs::metadata(&temporary).unwrap().ino();

    write_private_atomic(&directory.path().join("pending.json"), b"replacement")
        .expect("an unrelated leftover temporary must not block saving");

    assert_eq!(
        fs::read(directory.path().join("pending.json")).unwrap(),
        b"replacement"
    );
    assert_eq!(fs::read(&temporary).unwrap(), SENTINEL);
    assert_eq!(fs::metadata(&temporary).unwrap().ino(), inode);
}
