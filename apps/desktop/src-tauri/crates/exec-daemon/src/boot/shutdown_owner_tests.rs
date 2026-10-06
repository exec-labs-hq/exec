use super::ShutdownOwner;
use exec_domain::store::Store;
use std::sync::mpsc;
use std::time::Duration;
#[test]
fn pending_loop_writer_skips_store_close_and_never_writes_a_clean_marker() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open_in_memory().unwrap();
    let mut shutdown = ShutdownOwner::begin(root.path()).unwrap();
    assert_eq!(shutdown.previous.wording(), "stopped unexpectedly");
    let (started_tx, started_rx) = mpsc::sync_channel(1);
    let (release_tx, release_rx) = mpsc::sync_channel(1);
    shutdown
        .workers
        .spawn("blocked-run-report", move |_| {
            started_tx.send(()).unwrap();
            let _ = release_rx.recv();
        })
        .unwrap();
    started_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    let outcome = shutdown.join(None, Duration::from_millis(20));
    assert!(!shutdown.finish(outcome, &store, 5).unwrap());
    assert!(store.lock_connection().is_ok());
    assert!(!root.path().join("execd-clean-shutdown").exists());
    release_tx.send(()).unwrap();
    let outcome = shutdown.join(None, Duration::from_secs(1));
    assert!(shutdown.finish(outcome, &store, 6).unwrap());
    assert!(store.lock_connection().is_err());
}
#[test]
fn a_blocked_database_writer_prevents_a_marker_even_after_loop_lanes_join() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open_in_memory().unwrap();
    let mut shutdown = ShutdownOwner::begin(root.path()).unwrap();
    assert_eq!(shutdown.previous.wording(), "stopped unexpectedly");
    let outcome = shutdown.join(None, Duration::ZERO);
    let guard = store.lock_connection().unwrap();
    assert!(!shutdown.finish(outcome, &store, 5).unwrap());
    assert!(!root.path().join("execd-clean-shutdown").exists());
    drop(guard);
    assert!(shutdown.finish(outcome, &store, 6).unwrap());
}
