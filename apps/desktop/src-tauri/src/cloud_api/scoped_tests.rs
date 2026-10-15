#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Owning tests for the epoch-fenced cloud send. Real loopback HTTP; shared helpers live in `scoped_support`.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use super::scoped::{account_changed, send_fenced};
use super::scoped_support::*;
use crate::reliability::ServiceError;

#[tokio::test]
async fn an_epoch_change_during_credential_resolution_sends_nothing() {
    let (listener, client) = bound();
    let epoch = AtomicU64::new(EXPECTED);
    let error = send_fenced(
        || async {
            epoch.store(EXPECTED + 1, Ordering::SeqCst); // account changed while refreshing
            Ok("fresh".to_string())
        },
        || async { Ok(()) },
        || Ok(()),
        || epoch.load(Ordering::SeqCst),
        EXPECTED,
        &client,
        request(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "account_changed");
    assert!(!error.retryable);
    assert!(
        never_connected(&listener),
        "a request was sent for the previous account"
    );
}

// Boundary fixtures (contracts 13.1 and 13.6). The four checkpoints are bearer, gate, dispatch
// (hook epoch check, then `local`) and response. Every change below is injected AT its real
// boundary through shared state or the loopback server, never by counting epoch reads.
//
// The pre-send test was named `the_epoch_is_checked_again_immediately_before_dispatch`, but the
// epoch is now read right after the gate and again in the hook with nothing injectable between
// those two reads (`local` runs only after the hook's epoch read). The refusal that can actually
// be injected at the dispatch boundary is the synchronous `local` callback, so the test is
// renamed to say so. The epoch change during the gate stays covered by `scoped_gate_d`.

#[tokio::test]
async fn the_dispatch_local_check_refuses_after_the_gate_and_before_the_send() {
    let (listener, client) = bound();
    let epoch = AtomicU64::new(EXPECTED);
    let revoked = AtomicBool::new(false);
    let log = Mutex::new(Vec::<&'static str>::new());
    let error = send_fenced(
        || async {
            log.lock().unwrap().push("bearer");
            Ok("fresh".to_string())
        },
        || async {
            // The gate completes with authority intact; the revocation lands right after it.
            log.lock().unwrap().push("gate");
            revoked.store(true, Ordering::SeqCst);
            Ok(())
        },
        || {
            log.lock().unwrap().push("local");
            if revoked.load(Ordering::SeqCst) {
                Err(account_changed())
            } else {
                Ok(())
            }
        },
        || epoch.load(Ordering::SeqCst),
        EXPECTED,
        &client,
        request(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "account_changed");
    assert!(!error.retryable);
    assert_eq!(*log.lock().unwrap(), ["bearer", "gate", "local"]);
    assert!(
        never_connected(&listener),
        "a request was sent after the dispatch-local check refused"
    );
}

#[tokio::test]
async fn a_change_after_dispatch_is_account_changed_and_the_request_was_sent_once() {
    let (listener, client) = bound();
    // The account changes in the loopback server AFTER it accepted the request head and BEFORE
    // it writes the HTTP response; the epoch getter just reads that shared state.
    let epoch = Arc::new(AtomicU64::new(EXPECTED));
    let change = epoch.clone();
    let server = serve_once_with(listener.try_clone().unwrap(), move || {
        change.store(EXPECTED + 1, Ordering::SeqCst);
    });
    let error = send_fenced(
        || async { Ok("fresh".to_string()) },
        || async { Ok(()) },
        || Ok(()),
        || epoch.load(Ordering::SeqCst),
        EXPECTED,
        &client,
        request(),
    )
    .await
    .unwrap_err();
    let head = server.join().unwrap().expect("the request was dispatched");
    assert_eq!(error.code, "account_changed");
    assert!(
        !error.retryable,
        "an unknown purchase outcome is never retryable"
    );
    assert!(head.starts_with("POST /v1/media/images "));
    // Exactly one POST: the server accepts one connection and no retry reached the listener.
    assert!(
        never_connected(&listener),
        "a second request was sent after the account change"
    );
}

#[tokio::test]
async fn an_unchanged_epoch_sends_with_the_freshly_resolved_bearer() {
    let (listener, client) = bound();
    let log = Arc::new(Mutex::new(Vec::<&'static str>::new()));
    let seen = log.clone();
    let server = serve_once_with(listener.try_clone().unwrap(), move || {
        seen.lock().unwrap().push("head");
    });
    let body = send_fenced(
        || async {
            log.lock().unwrap().push("bearer");
            Ok("refreshed-token".to_string())
        },
        || async {
            log.lock().unwrap().push("gate");
            Ok(())
        },
        || {
            log.lock().unwrap().push("local");
            Ok(())
        },
        || EXPECTED,
        EXPECTED,
        &client,
        request(),
    )
    .await
    .unwrap();
    log.lock().unwrap().push("response");
    assert_eq!(body, b"{\"ok\":true}");
    // The named boundaries in order: bearer, gate, dispatch (local, then the server sees the head), response.
    assert_eq!(
        *log.lock().unwrap(),
        ["bearer", "gate", "local", "head", "response"]
    );
    let head = server.join().unwrap().unwrap().to_ascii_lowercase();
    assert!(head.contains("authorization: bearer refreshed-token"));
}

#[tokio::test]
async fn a_credential_failure_is_returned_unchanged_and_sends_nothing() {
    let (listener, client) = bound();
    let error = send_fenced(
        || async {
            Err(ServiceError::new(
                "signed_out",
                "Sign in to continue.",
                false,
            ))
        },
        || async { Ok(()) },
        || Ok(()),
        || EXPECTED,
        EXPECTED,
        &client,
        request(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "signed_out");
    assert!(never_connected(&listener));
}

// Authority-gate tests (contracts 13.6), written against `send_fenced` AS EXTRACTED: `gate` and
// `local` are accepted but not called. Expected against that baseline (UNRUN; the supervisor
// reports it): `scoped_gate_a..d` genuine assertion RED, `control_*` passes before and after.
// The absolute-deadline timing bug is a SEPARATE set (`generation/post_tests.rs`).
