//! `settle_failure` over the real Host child, correlated settlement and owner of `fixture.rs`.
//! They are written against `settle_failure` AS EXTRACTED: connection-only, `authority` accepted
//! but unused. Expected against that baseline (UNRUN; the supervisor reports the real result):
//!   - `refused_authority_prevents_the_failure_write`: genuine assertion RED
//!   - `revocation_while_the_reply_is_pending_refuses_publication`: genuine assertion RED
//!   - the two `control_*` tests pass before and after the recorded repair.
//!
//! A compile error is never RED. "Host effects" is the number of requests the child received.
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde_json::json;

use super::fixture::Fixture;
use super::OwnedHostCall;
use crate::studio::{deadline::Deadline, generation::settle_failure, host::errors};

static REQUEST: AtomicU64 = AtomicU64::new(20_000);
type Gate = Pin<Box<dyn Future<Output = Result<(), ServiceError>> + Send>>;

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
fn call(fixture: &Fixture) -> OwnedHostCall {
    OwnedHostCall {
        project: fixture.project.clone(),
        connection: fixture.connection.clone(),
        blobs: fixture.blobs.clone(),
        io: fixture.io.clone(),
        deadline: Deadline(Instant::now() + Duration::from_secs(4)),
        request_id: REQUEST.fetch_add(1, Ordering::Relaxed),
    }
}

#[tokio::test]
async fn refused_authority_prevents_the_failure_write() {
    let fixture = Fixture::new().await;
    let (owner, _dropped) = probe();
    let calls = AtomicUsize::new(0);
    let authority = |_: Deadline| -> Gate {
        calls.fetch_add(1, Ordering::AcqRel);
        Box::pin(async { Err(errors::unavailable()) })
    };
    let result = settle_failure(call(&fixture), "echo", json!({}), owner, || true, authority).await;
    // Capture every observation, then physically close the real child BEFORE any assertion can
    // fail, so an expected RED never leaks a running Host child.
    let succeeded = result.is_ok();
    let code = result.as_ref().err().map(|error| error.code.to_string());
    let attempts = fixture.attempts();
    let authority_calls = calls.load(Ordering::Acquire);
    fixture.close().await;
    assert!(
        !succeeded,
        "a refused full check was ignored and the failure was written"
    );
    assert_eq!(code.as_deref(), Some("unavailable"));
    assert_eq!(attempts, 0, "no Host request may be sent");
    assert_eq!(authority_calls, 1, "refused before the send");
}

#[tokio::test]
async fn revocation_while_the_reply_is_pending_refuses_publication() {
    let fixture = Fixture::new().await;
    let (owner, dropped) = probe();
    let revoked = AtomicBool::new(false);
    let calls = AtomicUsize::new(0);
    let authority = |_: Deadline| -> Gate {
        calls.fetch_add(1, Ordering::AcqRel);
        let refuse = revoked.load(Ordering::Acquire);
        Box::pin(async move {
            if refuse {
                Err(errors::unavailable())
            } else {
                Ok(())
            }
        })
    };
    let settle = settle_failure(call(&fixture), "hold", json!({}), owner, || true, authority);
    let revoke = async {
        fixture.until(|| fixture.attempts() == 1).await;
        // Accepted work is pending: nothing may be released yet (observed, asserted later).
        let held_while_pending = !dropped.load(Ordering::Acquire);
        revoked.store(true, Ordering::Release);
        fixture.release().await;
        held_while_pending
    };
    let (result, held_while_pending) = tokio::join!(settle, revoke);
    // Settlement has finished. Observe the owner without a panicking wait, then physically
    // close the real child BEFORE any assertion can fail.
    let until = Instant::now() + Duration::from_secs(4);
    while !dropped.load(Ordering::Acquire) && Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let owner_released = dropped.load(Ordering::Acquire);
    let succeeded = result.is_ok();
    let code = result.as_ref().err().map(|error| error.code.to_string());
    // The fixture's `attempts` file records EVERY request the child received, including the
    // `release` control, so read the actual named operations (project.directory is the fixture
    // root) instead of subtracting counts: one tested `hold` effect plus one `release` control.
    let operations: Vec<String> =
        std::fs::read_to_string(fixture.project.directory.join("attempts"))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect();
    let authority_calls = calls.load(Ordering::Acquire);
    fixture.close().await;
    assert!(
        held_while_pending,
        "the owner was released while the accepted work was pending"
    );
    assert!(
        !succeeded,
        "authority revoked while pending did not refuse publication"
    );
    assert_eq!(code.as_deref(), Some("unavailable"));
    assert_eq!(
        operations,
        ["hold", "release"],
        "exactly one tested hold effect and the one release control, no extra effect"
    );
    assert_eq!(authority_calls, 2, "before send and after settlement");
    assert!(
        owner_released,
        "the owner must be released once the accepted work settles"
    );
}

#[tokio::test]
async fn control_a_dead_connection_guard_still_refuses_and_sends_nothing() {
    let fixture = Fixture::new().await;
    let (owner, dropped) = probe();
    let authority = |_: Deadline| -> Gate { Box::pin(async { Ok(()) }) };
    let result = settle_failure(
        call(&fixture),
        "echo",
        json!({}),
        owner,
        || false,
        authority,
    )
    .await;
    assert_eq!(result.unwrap_err().code, "unavailable");
    assert_eq!(fixture.attempts(), 0);
    assert!(dropped.load(Ordering::Acquire));
    fixture.close().await;
}

#[tokio::test]
async fn control_allowed_authority_and_connection_send_exactly_once() {
    let fixture = Fixture::new().await;
    let (owner, dropped) = probe();
    let authority = |_: Deadline| -> Gate { Box::pin(async { Ok(()) }) };
    let value = settle_failure(call(&fixture), "echo", json!({}), owner, || true, authority)
        .await
        .unwrap();
    assert_eq!(value, json!({"ok":true}));
    assert_eq!(fixture.attempts(), 1);
    fixture.until(|| dropped.load(Ordering::Acquire)).await;
    fixture.close().await;
}
