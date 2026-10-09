//! Replay transaction behavior.
use super::*;

#[test]
fn effects_transaction_holds_the_write_lock_from_the_start() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("exec.db");
    let first = crate::db::open::open_connection(&path).unwrap();
    let second = crate::db::open::open_connection(&path).unwrap();
    second.busy_timeout(std::time::Duration::ZERO).unwrap();
    first.execute_batch("CREATE TABLE t(v)").unwrap();
    let tx = begin_effects(&first).unwrap();
    assert!(
        second.execute_batch("BEGIN IMMEDIATE").is_err(),
        "effects must own the write lock before their first read"
    );
    drop(tx);
    second.execute_batch("BEGIN IMMEDIATE; ROLLBACK").unwrap();
}
