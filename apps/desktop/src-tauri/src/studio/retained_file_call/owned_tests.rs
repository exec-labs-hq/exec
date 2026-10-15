//! `dispatch_owned_call` over the real Host connection, correlated files and I/O semaphore of
//! `fixture.rs` (no StudioState). It is a new interface, so no earlier behavior is claimed
//! RED; the `dispatch_file_call` tests in `tests.rs` remain the regression for the refactor.
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;

use super::fixture::{Fixture, ReadGate};
use super::{dispatch_owned_call, OwnedHostCall};
use crate::studio::{deadline::Deadline, host::errors};

/// Request ids above the fixture's own counter so the node child never sees a duplicate.
static REQUEST: AtomicU64 = AtomicU64::new(10_000);

/// Stands in for a `WorkHold`: it records the moment the retained owner is dropped.
struct Probe(Arc<AtomicBool>);
impl Drop for Probe {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}
fn probe() -> (Probe, Arc<AtomicBool>) {
    let dropped = Arc::new(AtomicBool::new(false));
    (Probe(dropped.clone()), dropped)
}

fn call(fixture: &Fixture, milliseconds: u64) -> OwnedHostCall {
    OwnedHostCall {
        project: fixture.project.clone(),
        connection: fixture.connection.clone(),
        blobs: fixture.blobs.clone(),
        io: fixture.io.clone(),
        deadline: Deadline(Instant::now() + Duration::from_millis(milliseconds)),
        request_id: REQUEST.fetch_add(1, Ordering::Relaxed),
    }
}

#[tokio::test]
async fn a_successful_call_returns_the_reply_and_releases_its_owner_after_settlement() {
    let fixture = Fixture::new().await;
    let (owner, dropped) = probe();
    let checks = AtomicUsize::new(0);
    let value = dispatch_owned_call(call(&fixture, 4000), "echo", json!({}), owner, || {
        checks.fetch_add(1, Ordering::AcqRel);
        async { Ok(()) }
    })
    .await
    .unwrap();
    assert_eq!(value, json!({"ok":true}));
    // The effect fence ran once before dispatch and once after the reply.
    assert_eq!(checks.load(Ordering::Acquire), 2);
    fixture.until(|| dropped.load(Ordering::Acquire)).await;
    fixture.close().await;
}

#[tokio::test]
async fn the_owner_survives_a_caller_timeout_until_the_held_request_settles() {
    let fixture = Fixture::new().await;
    let (owner, dropped) = probe();
    let result = dispatch_owned_call(call(&fixture, 500), "hold", json!({}), owner, || async {
        Ok(())
    })
    .await;
    assert_eq!(result.unwrap_err().code, "timeout");
    assert_eq!(fixture.attempts(), 1);
    // The caller is gone but the accepted request is not settled: nothing is released.
    assert!(!dropped.load(Ordering::Acquire));
    fixture.release().await;
    fixture.until(|| dropped.load(Ordering::Acquire)).await;
    fixture.close().await;
}

#[tokio::test]
async fn the_owner_survives_a_timeout_during_the_correlated_file_read_and_its_cleanup() {
    let fixture = Fixture::new().await;
    let mut read = ReadGate::hold(&fixture);
    let (owner, dropped) = probe();
    let result = dispatch_owned_call(call(&fixture, 1500), "file", json!({}), owner, || async {
        Ok(())
    })
    .await;
    read.reached().await;
    assert_eq!(result.unwrap_err().code, "timeout");
    // The physical reader is parked: its I/O permit and the owner are both still held.
    assert!(!dropped.load(Ordering::Acquire));
    assert!(fixture.io.available_permits() < 16);
    read.release();
    fixture.until(|| dropped.load(Ordering::Acquire)).await;
    fixture.until(|| fixture.io.available_permits() == 16).await;
    fixture.close().await;
}

#[tokio::test]
async fn a_refusing_effect_fence_sends_nothing_and_drops_the_owner() {
    let fixture = Fixture::new().await;
    let (owner, dropped) = probe();
    let result = dispatch_owned_call(call(&fixture, 4000), "echo", json!({}), owner, || async {
        Err(errors::unavailable())
    })
    .await;
    assert_eq!(result.unwrap_err().code, "unavailable");
    assert_eq!(fixture.attempts(), 0);
    assert!(dropped.load(Ordering::Acquire));
    fixture.close().await;
}

#[tokio::test]
async fn a_fence_that_fails_after_the_reply_refuses_publication_but_the_work_ran_once() {
    let fixture = Fixture::new().await;
    let (owner, dropped) = probe();
    let checks = AtomicUsize::new(0);
    let result = dispatch_owned_call(call(&fixture, 4000), "echo", json!({}), owner, || {
        let first = checks.fetch_add(1, Ordering::AcqRel) == 0;
        async move {
            if first {
                Ok(())
            } else {
                Err(errors::unavailable())
            }
        }
    })
    .await;
    assert_eq!(result.unwrap_err().code, "unavailable");
    assert_eq!(fixture.attempts(), 1);
    fixture.until(|| dropped.load(Ordering::Acquire)).await;
    fixture.close().await;
}

#[tokio::test]
async fn a_dead_connection_refuses_the_request_and_drops_the_owner() {
    let fixture = Fixture::new().await;
    fixture.connection.fail(errors::unavailable());
    let (owner, dropped) = probe();
    let result = dispatch_owned_call(call(&fixture, 4000), "echo", json!({}), owner, || async {
        Ok(())
    })
    .await;
    assert!(result.is_err());
    fixture.until(|| dropped.load(Ordering::Acquire)).await;
}
