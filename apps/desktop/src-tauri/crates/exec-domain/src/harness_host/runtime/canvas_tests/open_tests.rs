//! Opening and the first native send, over a REAL `HarnessHostBridge` and a fake node host (support:
//! `fixture.rs`). Specification tests of NEW ports, not fail-before-fix proofs.
use std::time::{Duration, Instant};

use super::super::canvas_control::interrupt_canvas_session;
use super::super::*;
use super::fixture::*;
use crate::auth_session::AccountLease;

#[tokio::test(flavor = "multi_thread")]
async fn a_live_open_goes_through_the_exact_running_bridge_and_the_token_reaches_only_the_create_request(
) {
    let f = fixture();
    let ready = open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap();
    let request = f.grants.request.lock().unwrap().clone().unwrap();
    assert_eq!(request.harness_session_id, ready.binding.session_id);
    assert!(
        f.runtime.canvas_session_is_admitted(&request),
        "Ready is admitted for hub-level authorization"
    );
    assert!(
        !f.runtime.canvas_session_is_ready(&request),
        "R1: no effect before the first native send"
    );
    assert_eq!(
        lines(&f, "creates.jsonl"),
        vec![serde_json::json!({"mode": "canvas_scoped", "hasToken": true})]
    );
    let slot = f
        .runtime
        .scoped_sessions
        .lock()
        .unwrap()
        .get(&ready.binding.session_id)
        .cloned()
        .unwrap();
    assert!(
        !format!("{slot:?}").contains(&"A".repeat(10)),
        "the secret is never stored or formatted"
    );
    assert!(f
        .sink
        .0
        .lock()
        .unwrap()
        .iter()
        .all(|(_, payload)| !payload.to_string().contains(&"A".repeat(10))));
    let other = f.spawn_bridge();
    *f.runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge: other,
    };
    assert!(
        !f.runtime.canvas_session_is_admitted(&request),
        "a restart is a different bridge Arc, not the stored Weak"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn effects_need_ready_and_the_first_native_send_while_initialization_accepts_a_starting_slot()
{
    let f = fixture();
    std::fs::write(f.core.path().join("hold"), b"").unwrap();
    let (runtime, request) = (f.runtime.clone(), open(&f, far()));
    let caller = tokio::spawn(async move { open_canvas_session(runtime, request).await });
    until(|| !lines(&f, "creates.jsonl").is_empty()).await;
    let grant = f.grants.request.lock().unwrap().clone().unwrap();
    assert!(
        f.runtime.canvas_session_is_admitted(&grant),
        "Starting: initialize and tools/list admission"
    );
    assert!(
        !f.runtime.canvas_session_is_ready(&grant),
        "Starting: NO native effect"
    );
    std::fs::remove_file(f.core.path().join("hold")).unwrap();
    let id = caller.await.unwrap().unwrap().binding.session_id;
    assert!(
        f.runtime.canvas_session_is_admitted(&grant) && !f.runtime.canvas_session_is_ready(&grant),
        "Ready but not prompted: still no effect"
    );
    send_canvas_session_text(
        f.runtime.clone(),
        &account(),
        "thread-1",
        "project-1",
        "run-1",
        &id,
        "design it".into(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(lines(&f, "sends.jsonl").len(), 1);
    assert!(
        f.runtime.canvas_session_is_ready(&grant),
        "Ready AND prompted: the effect gate opens"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_send_that_passed_the_exact_binding_marks_prompted() {
    let f = fixture();
    let id = open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap()
        .binding
        .session_id;
    let grant = f.grants.request.lock().unwrap().clone().unwrap();
    for (thread, project, run) in [
        ("thread-2", "project-1", "run-1"),
        ("thread-1", "project-2", "run-1"),
        ("thread-1", "project-1", "run-2"),
    ] {
        let refused = send_canvas_session_text(
            f.runtime.clone(),
            &account(),
            thread,
            project,
            run,
            &id,
            "x".into(),
            None,
        )
        .await;
        assert_eq!(refused.unwrap_err().code, "scoped_session_unavailable");
    }
    let wrong_account = AccountLease {
        user_id: "user-1".into(),
        epoch: 8,
    };
    assert!(send_canvas_session_text(
        f.runtime.clone(),
        &wrong_account,
        "thread-1",
        "project-1",
        "run-1",
        &id,
        "x".into(),
        None
    )
    .await
    .is_err());
    assert!(
        lines(&f, "sends.jsonl").is_empty() && !f.runtime.canvas_session_is_ready(&grant),
        "refused sends dispatch nothing and never mark prompted"
    );
    interrupt_canvas_session(&f.runtime, &retained(&id)).await;
    assert!(
        !f.runtime.canvas_session_is_ready(&grant),
        "interrupt never marks prompted"
    );
    send_canvas_session_text(
        f.runtime.clone(),
        &account(),
        "thread-1",
        "project-1",
        "run-1",
        &id,
        "x".into(),
        None,
    )
    .await
    .unwrap();
    assert!(f.runtime.canvas_session_is_ready(&grant));
    assert!(f.runtime.invalidate_canvas_slot(&id).is_some());
    assert!(
        !f.runtime.canvas_session_is_ready(&grant),
        "a Closing slot never accepts effects, prompted or not"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn caller_budget_expiry_returns_finitely_revokes_first_keeps_the_slot_and_closes_the_late_ready_once(
) {
    let f = fixture();
    std::fs::write(f.core.path().join("hold"), b"").unwrap();
    let control = CanvasStartControl::new(Instant::now() + Duration::from_millis(300));
    let started = Instant::now();
    let error = open_canvas_session(f.runtime.clone(), open(&f, control.clone()))
        .await
        .unwrap_err();
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "the caller returns within its budget while the create is still held"
    );
    assert!(
        error.retryable && error.message == "The coding agent did not start in time. Try again."
    );
    let request = f.grants.request.lock().unwrap().clone().unwrap();
    assert!(!control.is_live() && !f.runtime.canvas_session_is_admitted(&request));
    assert!(
        f.runtime
            .scoped_sessions
            .lock()
            .unwrap()
            .contains_key(&request.harness_session_id),
        "capacity stays while the child may still start"
    );
    assert_eq!(
        *f.grants.seen.lock().unwrap(),
        vec![false],
        "revoke ran only after the slot was invalid"
    );
    assert_eq!(events(&f, "retired"), 0);
    std::fs::remove_file(f.core.path().join("hold")).unwrap();
    until(|| events(&f, "retired") == 1).await;
    assert_eq!(
        lines(&f, "closes.jsonl").len(),
        1,
        "exactly one correlated close for the late ready"
    );
    assert!(f.runtime.scoped_sessions.lock().unwrap().is_empty());
    assert_eq!(
        (events(&f, "pending"), events(&f, "retired")),
        (0, 1),
        "a closed late ready only retires"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refusing_gate_after_the_bridge_is_acquired_enqueues_no_create_and_retires_the_slot() {
    let f = fixture();
    let mut request = open(&f, far());
    request.gate = Arc::new(|| {
        Err(ServiceError::new(
            "signed_out",
            "Sign in to continue.",
            false,
        ))
    });
    let error = open_canvas_session(f.runtime.clone(), request)
        .await
        .unwrap_err();
    assert_eq!(error.code, "signed_out");
    assert!(
        lines(&f, "creates.jsonl").is_empty(),
        "the gate is rechecked with the bridge in hand, before the enqueue"
    );
    assert!(f.runtime.scoped_sessions.lock().unwrap().is_empty());
    let issued = f
        .grants
        .request
        .lock()
        .unwrap()
        .iter()
        .map(|r| r.harness_session_id.clone())
        .collect::<Vec<_>>();
    assert_eq!(
        *f.grants.revoked.lock().unwrap(),
        issued,
        "an issued grant is revoked"
    );
    assert_eq!(
        events(&f, "retired"),
        1,
        "removal under never_enqueued publishes retired once"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_starting_slot_whose_captured_bridge_was_replaced_is_not_admitted_and_its_late_ready_is_never_promoted(
) {
    let f = fixture();
    std::fs::write(f.core.path().join("hold"), b"").unwrap();
    let control = far();
    let (runtime, request) = (f.runtime.clone(), open(&f, control.clone()));
    let caller = tokio::spawn(async move { open_canvas_session(runtime, request).await });
    until(|| !lines(&f, "creates.jsonl").is_empty()).await;
    let grant = f.grants.request.lock().unwrap().clone().unwrap();
    assert!(
        f.runtime.canvas_session_is_admitted(&grant),
        "Starting + live control + the bridge that holds the create"
    );
    let other = f.spawn_bridge();
    *f.runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge: other,
    };
    assert!(control.is_live(), "the control alone would still say yes");
    assert!(
        !f.runtime.canvas_session_is_admitted(&grant),
        "the captured bridge is no longer the authoritative one"
    );
    std::fs::remove_file(f.core.path().join("hold")).unwrap();
    assert!(
        caller.await.unwrap().is_err(),
        "the late ready arrives on a replaced bridge: never promoted"
    );
}
