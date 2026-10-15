//! Small fixture helpers: identities, polling and the pending-retry assertion.

use std::time::{Duration, Instant};

use super::super::canvas_control::close_canvas_session_bounded;
use super::super::*;
use super::fixture::*;
use crate::auth_session::AccountLease;
use crate::harness_host::bridge::HarnessHostBridge;

pub(super) fn account() -> AccountLease {
    AccountLease {
        user_id: "user-1".into(),
        epoch: 7,
    }
}

/// The identity native would send: the CAPTURED epoch (7), independent of the current lease epoch.
pub(super) fn retained(session: &str) -> CanvasRetained {
    CanvasRetained {
        user_id: "user-1".into(),
        account_epoch: 7,
        thread_id: "thread-1".into(),
        project_id: "project-1".into(),
        run_id: "run-1".into(),
        session_id: session.into(),
    }
}

pub(super) async fn until(mut check: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(10);
    while !check() {
        assert!(Instant::now() < end, "condition not reached within 10 s");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

pub(super) fn running_bridge(f: &Fixture) -> Arc<HarnessHostBridge> {
    match &*f.runtime.state.lock().unwrap() {
        RuntimeState::Running { bridge, .. } => bridge.clone(),
        _ => unreachable!("the fixture installs Running"),
    }
}

/// One manual retry while the witness is Pending: nothing may be reclaimed, replaced or re-authorized.
pub(super) async fn assert_retained_while_pending(f: &Fixture, id: &str) {
    let identity = retained(id);
    let retry = close_canvas_session_bounded(
        f.runtime.clone(),
        "user-1",
        &identity,
        Duration::from_millis(200),
    );
    let error = retry.await.unwrap_err();
    assert_eq!(
        (error.code.as_str(), error.retryable),
        ("harness_stopping", true)
    );
    let grant = f.grants.request.lock().unwrap().clone().unwrap();
    {
        let slots = f.runtime.scoped_sessions.lock().unwrap();
        let slot = slots.get(id).expect("capacity retained");
        assert!(matches!(
            slot.canvas.as_ref().unwrap().phase,
            CanvasPhase::Closing
        ));
    }
    assert!(
        !f.runtime.canvas_session_is_admitted(&grant),
        "MCP stays invalid"
    );
    assert!(
        f.grants
            .revoked
            .lock()
            .unwrap()
            .iter()
            .any(|revoked| revoked == id),
        "revoked before any wait"
    );
    let replacement = open_canvas_session(f.runtime.clone(), open(f, far()))
        .await
        .unwrap_err();
    assert_eq!(
        replacement.code, "canvas_session_active",
        "no replacement is admitted"
    );
    assert_eq!(
        events(f, "retired"),
        0,
        "no event claims retirement before BOTH facts"
    );
    assert!(
        events(f, "pending") <= 1,
        "pending is published at most once per slot"
    );
}
