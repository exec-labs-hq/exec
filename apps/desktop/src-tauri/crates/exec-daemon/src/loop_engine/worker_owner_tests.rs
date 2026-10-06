use super::WorkerOwner;
use std::sync::mpsc;
use std::time::{Duration, Instant};
#[test]
fn shutdown_interrupts_the_ten_second_health_and_idle_sleeps() {
    let mut owner = WorkerOwner::new();
    let (ready_tx, ready_rx) = mpsc::sync_channel(1);
    owner
        .spawn("sleeping-loop-health", move |stop| {
            ready_tx.send(()).unwrap();
            stop.wait(Duration::from_secs(10));
        })
        .unwrap();
    ready_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    let start = Instant::now();
    let result = owner.join(Duration::from_millis(100));
    assert!(result.is_clean());
    assert_eq!(result.joined, 1);
    assert!(start.elapsed() < Duration::from_secs(1));
}
#[test]
fn an_in_flight_start_retains_pending_evidence_until_it_returns() {
    let mut owner = WorkerOwner::new();
    let (ready_tx, ready_rx) = mpsc::sync_channel(1);
    let (release_tx, release_rx) = mpsc::sync_channel(1);
    owner
        .spawn("in-flight-start", move |_| {
            ready_tx.send(()).unwrap();
            let _ = release_rx.recv();
        })
        .unwrap();
    ready_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    assert_eq!(owner.join(Duration::from_millis(20)).pending, 1);
    release_tx.send(()).unwrap();
    assert!(owner.join(Duration::from_secs(1)).is_clean());
}
