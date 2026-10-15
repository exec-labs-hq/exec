//! Contracts 13.7: the initial `generation.begin` response is bounded by the caller's admission
//! deadline, while the accepted physical call keeps its owner (slot and memory) until settlement.
//! The real Host connection of `fixture.rs` stands in for the live Effects host call; `Probe`
//! stands in for `WorkHold`, exactly as in `owned_tests.rs`.
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::fixture::Fixture;
use super::{dispatch_owned_call, OwnedHostCall};
use crate::studio::{deadline::Deadline, generation::send_begin};

static REQUEST: AtomicU64 = AtomicU64::new(20_000);

struct Probe(Arc<AtomicBool>);
impl Drop for Probe {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

/// The eight-line shape of `LiveEffects::host`, over the fixture's `hold` operation.
// The lifetime is named because it appears inside the returned `FnOnce` signature, where it cannot be elided.
#[allow(clippy::needless_lifetimes)]
fn host<'a>(
    fixture: &'a Fixture,
    owner: Probe,
) -> impl FnOnce(
    Value,
    Deadline,
) -> std::pin::Pin<
    Box<dyn std::future::Future<Output = Result<Value, crate::reliability::ServiceError>> + 'a>,
> {
    move |args, deadline| {
        Box::pin(async move {
            let call = OwnedHostCall {
                project: fixture.project.clone(),
                connection: fixture.connection.clone(),
                blobs: fixture.blobs.clone(),
                io: fixture.io.clone(),
                deadline,
                request_id: REQUEST.fetch_add(1, Ordering::Relaxed),
            };
            dispatch_owned_call(call, "hold", args, owner, || async { Ok(()) }).await
        })
    }
}

fn after(milliseconds: u64) -> Deadline {
    Deadline(Instant::now() + Duration::from_millis(milliseconds))
}

#[tokio::test]
async fn a_begin_that_outlasts_the_initial_deadline_times_out_at_it_and_keeps_its_owner() {
    let fixture = Fixture::new().await;
    let dropped = Arc::new(AtomicBool::new(false));
    let started = Instant::now();
    let result = send_begin(
        host(&fixture, Probe(dropped.clone())),
        json!({}),
        after(500),
        after(150_000),
    )
    .await;
    let elapsed = started.elapsed();
    assert_eq!(
        result.as_ref().map_err(|error| error.code.as_str()),
        Err("timeout"),
        "the caller must be answered at its own deadline"
    );
    assert!(elapsed < Duration::from_millis(1200), "waited {elapsed:?}");
    // One accepted begin, still physically running: its owner is NOT released by the timeout.
    assert_eq!(fixture.attempts(), 1);
    assert!(!dropped.load(Ordering::Acquire));
    fixture.release().await;
    fixture.until(|| dropped.load(Ordering::Acquire)).await;
    fixture.close().await;
}

#[tokio::test]
async fn control_a_reply_inside_the_initial_deadline_is_returned_and_the_owner_released() {
    let fixture = Fixture::new().await;
    let dropped = Arc::new(AtomicBool::new(false));
    let call = send_begin(
        host(&fixture, Probe(dropped.clone())),
        json!({}),
        after(4000),
        after(150_000),
    );
    let (result, _) = tokio::join!(call, async {
        fixture.until(|| fixture.attempts() == 1).await;
        fixture.release().await;
    });
    assert!(result.is_ok(), "{:?}", result.err().map(|error| error.code));
    fixture.until(|| dropped.load(Ordering::Acquire)).await;
    // The `hold` plus the fixture's own `release`: begin itself was sent once.
    assert_eq!(fixture.attempts(), 2);
    fixture.close().await;
}

/// The same accepted begin, owned by a REAL registry slot and memory reservation (`WorkHold`):
/// answering the caller at its deadline must not return capacity to the pool.
#[tokio::test]
async fn a_caller_timeout_does_not_release_the_pool_slot_or_memory_of_accepted_work() {
    use crate::studio::generation::{reservation_units, GenerationRegistry, WorkHold};

    let fixture = Fixture::new().await;
    let registry = GenerationRegistry::new();
    let slot = registry.admit("user-a", &fixture.project).unwrap();
    let memory = registry
        .memory
        .reserve(reservation_units(1, 0).unwrap(), after(1000))
        .await
        .unwrap();
    let available_held = registry.memory.available_units();
    let hold = WorkHold::new(slot, memory);
    let dropped = Arc::new(AtomicBool::new(false));
    let owner = (hold, Probe(dropped.clone()));
    let fixture_ref = &fixture;
    let result = send_begin(
        |args, deadline| async move {
            let call = OwnedHostCall {
                project: fixture_ref.project.clone(),
                connection: fixture_ref.connection.clone(),
                blobs: fixture_ref.blobs.clone(),
                io: fixture_ref.io.clone(),
                deadline,
                request_id: REQUEST.fetch_add(1, Ordering::Relaxed),
            };
            dispatch_owned_call(call, "hold", args, owner, || async { Ok(()) }).await
        },
        json!({}),
        after(400),
        after(150_000),
    )
    .await;
    assert_eq!(result.unwrap_err().code, "timeout");
    // The caller is gone; the accepted begin still runs, so slot, per-user count and memory stay held.
    assert_eq!(registry.live(), (1, 1));
    assert_eq!(fixture.project.active_generations.load(Ordering::SeqCst), 1);
    assert_eq!(registry.memory.available_units(), available_held);
    fixture.release().await;
    fixture.until(|| dropped.load(Ordering::Acquire)).await;
    fixture.until(|| registry.live() == (0, 0)).await;
    assert_eq!(fixture.project.active_generations.load(Ordering::SeqCst), 0);
    fixture.close().await;
}
