use super::*;
use std::{fs, os::fd::AsRawFd};

fn swap(dir: &super::dir::Dir, from: &str, to: &str) {
    let from = super::dir::component(from).unwrap();
    let to = super::dir::component(to).unwrap();
    #[cfg(target_os = "macos")]
    let result = unsafe {
        libc::renameatx_np(
            dir.file.as_raw_fd(),
            from.as_ptr(),
            dir.file.as_raw_fd(),
            to.as_ptr(),
            libc::RENAME_SWAP,
        )
    };
    #[cfg(target_os = "linux")]
    let result = unsafe {
        libc::renameat2(
            dir.file.as_raw_fd(),
            from.as_ptr(),
            dir.file.as_raw_fd(),
            to.as_ptr(),
            libc::RENAME_EXCHANGE,
        )
    };
    assert_eq!(result, 0);
    dir.sync().unwrap();
}

fn crash_after_exchange(competing: bool) -> (tempfile::TempDir, RecoverySpool, super::dir::Dir) {
    let temp = tempfile::tempdir().unwrap();
    let dir = super::dir::Dir::open(temp.path(), false, false).unwrap();
    let spool = RecoverySpool::new(&temp.path().join("recovery")).unwrap();
    dir.create("note.md", b"original", 0o644).unwrap();
    let files = spool
        .prepare("crash", b"intended", Some(b"original"))
        .unwrap();
    let captured = ".exec-memory-crash.tmp";
    dir.create(captured, b"intended", 0o600).unwrap();
    spool
        .record_capture(&files, &dir, captured, "note.md")
        .unwrap();
    if competing {
        fs::write(temp.path().join("note.md"), b"human edit").unwrap();
    }
    swap(&dir, captured, "note.md");
    (temp, spool, dir)
}

#[test]
fn receipt_cleanup_cannot_discard_unreconciled_late_edit() {
    let (temp, spool, _dir) = crash_after_exchange(true);
    assert!(matches!(
        spool.complete("crash"),
        Err(NoteError::Conflict { .. })
    ));
    assert_eq!(spool.read_intended("crash").unwrap(), b"intended");
    assert_eq!(
        fs::read(temp.path().join(".exec-memory-crash.tmp")).unwrap(),
        b"human edit"
    );
}

#[test]
fn crash_exchange_reconciliation_preserves_preimage_then_cleanup_is_idempotent() {
    let (_temp, spool, dir) = crash_after_exchange(false);
    spool.reconcile_capture("crash").unwrap();
    assert_eq!(dir.read("note.md", 100).unwrap(), b"intended");
    assert!(!dir.regular_exists(".exec-memory-crash.tmp").unwrap());
    assert_eq!(spool.read_preimage("crash").unwrap().unwrap(), b"original");
    spool.complete("crash").unwrap();
    spool.complete("crash").unwrap();
}

#[test]
fn prepared_before_exchange_can_be_retried_with_same_identity() {
    let temp = tempfile::tempdir().unwrap();
    let dir = super::dir::Dir::open(temp.path(), false, false).unwrap();
    let spool = RecoverySpool::new(&temp.path().join("recovery")).unwrap();
    dir.create("note.md", b"original", 0o600).unwrap();
    let files = spool
        .prepare("prepared", b"intended", Some(b"original"))
        .unwrap();
    dir.create(".exec-memory-prepared.tmp", b"intended", 0o600)
        .unwrap();
    spool
        .record_capture(&files, &dir, ".exec-memory-prepared.tmp", "note.md")
        .unwrap();
    spool.reconcile_capture("prepared").unwrap();
    let committed = super::atomic_replace::publish(
        &dir,
        "note.md",
        b"intended",
        Some(&content_hash(b"original")),
        &spool,
        "prepared",
    )
    .unwrap();
    spool.complete(&committed.operation_id).unwrap();
    assert_eq!(dir.read("note.md", 100).unwrap(), b"intended");
}

#[test]
fn checked_move_capture_preserves_and_restores_late_editor_bytes() {
    let temp = tempfile::tempdir().unwrap();
    let dir = super::dir::Dir::open(temp.path(), false, false).unwrap();
    let spool = RecoverySpool::new(&temp.path().join("recovery")).unwrap();
    dir.create("note.md", b"original", 0o644).unwrap();
    let result = super::atomic_replace::remove_with_hook(
        &dir,
        "note.md",
        &content_hash(b"original"),
        &spool,
        "move",
        || {
            fs::write(temp.path().join("external.tmp"), b"human edit").unwrap();
            fs::rename(
                temp.path().join("external.tmp"),
                temp.path().join("note.md"),
            )
            .unwrap();
        },
    );
    assert!(matches!(
        result,
        Err(NoteError::Conflict {
            reason: "late_move_edit",
            ..
        })
    ));
    assert_eq!(dir.read("note.md", 100).unwrap(), b"human edit");
    assert!(spool.complete("move").is_err());
}
