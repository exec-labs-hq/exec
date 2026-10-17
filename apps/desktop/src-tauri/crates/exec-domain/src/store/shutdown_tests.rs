//! Closing is a Store-instance boundary, never damage to the saved database.
use super::Store;
use std::time::{Duration, Instant};

#[test]
fn a_blocked_writer_prevents_close_checkpoint_and_clean_shutdown_evidence() {
    let store = Store::open_in_memory().unwrap();
    let _writer = store.lock_connection().unwrap();
    let start = Instant::now();
    assert!(
        !store.shutdown_close_and_checkpoint(),
        "a busy writer cannot be called checkpointed"
    );
    assert!(start.elapsed() < Duration::from_secs(1));
}
#[test]
fn a_closed_store_refuses_late_writes_and_a_reopened_store_still_works() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("work.db");
    let store = Store::open(&path).unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch("CREATE TABLE close_probe(value INTEGER); INSERT INTO close_probe VALUES(1)")
        .unwrap();
    assert!(store.shutdown_close_and_checkpoint());
    assert!(
        store.lock_connection().is_err(),
        "late access must be fenced after checkpoint"
    );
    drop(store);
    let reopened = Store::open(&path).unwrap();
    let value: i64 = reopened
        .lock_connection()
        .unwrap()
        .query_row("SELECT value FROM close_probe", [], |r| r.get(0))
        .unwrap();
    assert_eq!(value, 1);
    reopened
        .lock_connection()
        .unwrap()
        .execute("INSERT INTO close_probe VALUES(2)", [])
        .unwrap();
}

#[test]
fn an_external_reader_prevents_a_clean_checkpoint_and_the_store_stays_closed() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("exec.db");
    let store = Store::open(&path).unwrap();
    let reader = rusqlite::Connection::open(&path).unwrap();
    reader
        .execute_batch("BEGIN; SELECT count(*) FROM users;")
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute("CREATE TABLE late_write(value TEXT)", [])
        .unwrap();
    let began = std::time::Instant::now();
    assert!(!store.shutdown_close_and_checkpoint());
    // The 250ms shutdown busy timeout makes this take about 0.3s. Without it the connection's
    // normal 5s timeout applies, so the limit only has to separate those two and still hold on a
    // slow shared runner.
    assert!(began.elapsed() < std::time::Duration::from_secs(3));
    assert!(store.lock_connection().is_err());
    reader.execute_batch("ROLLBACK").unwrap();
}
