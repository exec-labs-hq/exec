#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The gate and local-check ports of the scoped send (contracts 13.6); helpers in `scoped_support`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use super::scoped::send_fenced;
use super::scoped_support::*;
use crate::reliability::ServiceError;

#[tokio::test]
async fn scoped_gate_a_refused_gate_after_the_bearer_sends_nothing() {
    let (listener, client) = bound();
    let server = serve_once(listener);
    let result = send_fenced(
        || async { Ok("fresh".to_string()) },
        || async { Err(ServiceError::new("unavailable", "revoked", true)) },
        || Ok(()),
        || EXPECTED,
        EXPECTED,
        &client,
        request(),
    )
    .await;
    assert!(
        result.is_err(),
        "the refused gate was ignored and the request succeeded"
    );
    assert_eq!(result.unwrap_err().code, "unavailable");
    assert!(
        server.join().unwrap().is_none(),
        "a purchase was dispatched after the gate refused"
    );
}

#[tokio::test]
async fn scoped_gate_b_a_refused_local_check_at_dispatch_sends_nothing() {
    let (listener, client) = bound();
    let server = serve_once(listener);
    let result = send_fenced(
        || async { Ok("fresh".to_string()) },
        || async { Ok(()) },
        || Err(ServiceError::new("unavailable", "revoked", true)),
        || EXPECTED,
        EXPECTED,
        &client,
        request(),
    )
    .await;
    assert!(
        result.is_err(),
        "the refused local check was ignored and the request succeeded"
    );
    assert_eq!(result.unwrap_err().code, "unavailable");
    assert!(
        server.join().unwrap().is_none(),
        "a purchase was dispatched after the local check refused"
    );
}

#[tokio::test]
async fn scoped_gate_c_the_order_is_bearer_then_gate_then_local() {
    let (listener, client) = bound();
    let server = serve_once(listener);
    let log = Mutex::new(Vec::<&'static str>::new());
    let _ = send_fenced(
        || async {
            log.lock().unwrap().push("bearer");
            Ok("fresh".to_string())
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
    .await;
    let _ = server.join();
    assert_eq!(*log.lock().unwrap(), ["bearer", "gate", "local"]);
}

#[tokio::test]
async fn scoped_gate_d_an_epoch_change_during_the_gate_sends_nothing() {
    let (listener, client) = bound();
    let server = serve_once(listener);
    let epoch = AtomicU64::new(EXPECTED);
    let result = send_fenced(
        || async { Ok("fresh".to_string()) },
        || async {
            epoch.store(EXPECTED + 1, Ordering::SeqCst);
            Ok(())
        },
        || Ok(()),
        || epoch.load(Ordering::SeqCst),
        EXPECTED,
        &client,
        request(),
    )
    .await;
    assert!(
        result.is_err(),
        "the epoch change during the gate was not observed"
    );
    assert_eq!(result.unwrap_err().code, "account_changed");
    assert!(
        server.join().unwrap().is_none(),
        "a request was sent after the account changed during the gate"
    );
}

#[tokio::test]
async fn control_scoped_gate_allowed_callbacks_send_exactly_once() {
    let (listener, client) = bound();
    let server = serve_once(listener);
    let body = send_fenced(
        || async { Ok("fresh".to_string()) },
        || async { Ok(()) },
        || Ok(()),
        || EXPECTED,
        EXPECTED,
        &client,
        request(),
    )
    .await
    .unwrap();
    assert_eq!(body, b"{\"ok\":true}");
    assert!(server.join().unwrap().is_some());
}
