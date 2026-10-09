use super::*;
use std::fs;
#[test]
fn late_editor_rename_preserves_actual_displaced_bytes() {
    let temp = tempfile::tempdir().unwrap();
    let dir = super::dir::Dir::open(temp.path(), false, false).unwrap();
    let spool = RecoverySpool::new(&temp.path().join("recovery")).unwrap();
    let original = b"old bytes";
    let intended = b"Exec edit";
    let competing = b"human edit after check";
    dir.create("note.md", original, 0o600).unwrap();
    let result = super::atomic_replace::publish_with_hook(
        &dir,
        "note.md",
        intended,
        Some(&content_hash(original)),
        &spool,
        "race-proof",
        || {
            fs::write(temp.path().join("external.tmp"), competing).unwrap();
            fs::rename(
                temp.path().join("external.tmp"),
                temp.path().join("note.md"),
            )
            .unwrap();
        },
    );
    let NoteError::Conflict { recovery_paths, .. } =
        result.expect_err("late external edit must report conflict")
    else {
        panic!("expected conflict")
    };
    let versions = recovery_paths
        .iter()
        .filter_map(|p| fs::read(p).ok())
        .collect::<Vec<_>>();
    assert!(versions.iter().any(|v| v == intended));
    assert!(versions.iter().any(|v| v == competing));
    assert_eq!(fs::read(temp.path().join("note.md")).unwrap(), intended);
}
#[test]
fn new_destination_appearing_during_publish_is_not_overwritten() {
    let temp = tempfile::tempdir().unwrap();
    let dir = super::dir::Dir::open(temp.path(), false, false).unwrap();
    let spool = RecoverySpool::new(&temp.path().join("recovery")).unwrap();
    let result = super::atomic_replace::publish_with_hook(
        &dir,
        "new.md",
        b"Exec",
        None,
        &spool,
        "create-proof",
        || {
            fs::write(temp.path().join("new.md"), b"human").unwrap();
        },
    );
    assert!(result.is_err());
    assert_eq!(fs::read(temp.path().join("new.md")).unwrap(), b"human");
}

#[test]
fn late_hardlink_cannot_change_permissions_of_an_outside_file() {
    use std::os::unix::fs::PermissionsExt;
    let temp = tempfile::tempdir().unwrap();
    let dir = super::dir::Dir::open(temp.path(), false, false).unwrap();
    let spool = RecoverySpool::new(&temp.path().join("recovery")).unwrap();
    dir.create("note.md", b"original", 0o644).unwrap();
    dir.create("outside.md", b"human", 0o644).unwrap();
    let result = super::atomic_replace::publish_with_hook(
        &dir,
        "note.md",
        b"intended",
        Some(&content_hash(b"original")),
        &spool,
        "hardlink-race",
        || {
            fs::remove_file(temp.path().join("note.md")).unwrap();
            fs::hard_link(temp.path().join("outside.md"), temp.path().join("note.md")).unwrap();
        },
    );
    assert!(result.is_err());
    assert_eq!(
        fs::metadata(temp.path().join("outside.md"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o644
    );
    assert_eq!(fs::read(temp.path().join("outside.md")).unwrap(), b"human");
}
