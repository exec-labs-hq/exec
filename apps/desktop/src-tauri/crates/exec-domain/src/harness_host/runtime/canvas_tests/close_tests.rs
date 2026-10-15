//! Close, single-flight, shutdown and observer ordering over a REAL bridge and fake host (support:
//! `fixture.rs`). Specification tests of NEW ports, not fail-before-fix proofs.
//! Provenance for the terminal envelope: `store/ledger/harness_event_outbox_tests.rs` (`TurnEvent`).
use super::super::canvas_control::close_canvas_session_bounded;
use super::super::*;
use super::fixture::*;
use crate::harness_host::protocol::{
    HarnessEvent, HarnessEventEnvelope, TurnEvent, TurnEventStatus,
};

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_close_retains_capacity_and_singleton_invalid_and_a_retry_retires_once() {
    let f = fixture();
    let id = open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap()
        .binding
        .session_id;
    std::fs::write(f.core.path().join("fail-close"), b"").unwrap();
    assert!(
        close_canvas_session(f.runtime.clone(), "user-1", &retained(&id))
            .await
            .is_err()
    );
    let request = f.grants.request.lock().unwrap().clone().unwrap();
    assert!(!f.runtime.canvas_session_is_admitted(&request));
    assert!(f.runtime.scoped_sessions.lock().unwrap().contains_key(&id));
    let again = open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap_err();
    assert_eq!(again.code, "canvas_session_active");
    assert_eq!((events(&f, "retired"), events(&f, "pending")), (0, 1));
    std::fs::remove_file(f.core.path().join("fail-close")).unwrap();
    close_canvas_session(f.runtime.clone(), "user-1", &retained(&id))
        .await
        .unwrap();
    assert!(f.runtime.scoped_sessions.lock().unwrap().is_empty());
    assert_eq!(
        (events(&f, "retired"), events(&f, "pending")),
        (1, 1),
        "each published once"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn simultaneous_close_and_manual_retry_send_exactly_one_session_close_and_publish_retired_once(
) {
    let f = fixture();
    let id = open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap()
        .binding
        .session_id;
    std::fs::write(f.core.path().join("hold-close"), b"").unwrap();
    let (runtime, identity) = (f.runtime.clone(), retained(&id));
    let first =
        tokio::spawn(async move { close_canvas_session(runtime, "user-1", &identity).await });
    until(|| lines(&f, "closes.jsonl").len() == 1).await;
    let second = close_canvas_session(f.runtime.clone(), "user-1", &retained(&id))
        .await
        .unwrap_err();
    assert_eq!(
        (second.code.as_str(), second.retryable),
        ("canvas_close_in_progress", true)
    );
    assert_eq!(
        *f.grants.revoked.lock().unwrap(),
        vec![id.clone(), id.clone()],
        "revoke is idempotent and runs on every attempt"
    );
    std::fs::remove_file(f.core.path().join("hold-close")).unwrap();
    first.await.unwrap().unwrap();
    assert_eq!(
        lines(&f, "closes.jsonl").len(),
        1,
        "exactly one session.close reached the host"
    );
    assert_eq!(events(&f, "retired"), 1);
    assert!(f.runtime.scoped_sessions.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_same_user_reauthentication_with_a_newer_lease_epoch_still_cleans_the_captured_epoch_slot(
) {
    let f = fixture();
    let id = open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap()
        .binding
        .session_id;
    let forged = CanvasRetained {
        account_epoch: 8,
        ..retained(&id)
    };
    let wrong_epoch = close_canvas_session(f.runtime.clone(), "user-1", &forged)
        .await
        .unwrap_err();
    assert_eq!(
        wrong_epoch.code, "scoped_session_unavailable",
        "only the binding's captured epoch matches"
    );
    let other_user = close_canvas_session(f.runtime.clone(), "user-2", &retained(&id))
        .await
        .unwrap_err();
    assert_eq!(
        other_user.code, "scoped_session_unavailable",
        "a different user never matches"
    );
    close_canvas_session(f.runtime.clone(), "user-1", &retained(&id))
        .await
        .unwrap();
    assert!(f.runtime.scoped_sessions.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn runtime_shutdown_retires_only_confirmed_slots_and_never_claims_retirement_for_unresolved_ones(
) {
    let f = fixture();
    open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap();
    let request = f.grants.request.lock().unwrap().clone().unwrap();
    f.runtime.shutdown();
    assert!(!f.runtime.canvas_session_is_admitted(&request));
    assert_eq!(
        *f.grants.revoked.lock().unwrap(),
        vec![request.harness_session_id.clone()]
    );
    assert_eq!(*f.grants.seen.lock().unwrap(), vec![false]);
    let kept = f
        .runtime
        .scoped_sessions
        .lock()
        .unwrap()
        .contains_key(&request.harness_session_id);
    if kept {
        assert_eq!(
            (events(&f, "retired"), events(&f, "pending")),
            (0, 1),
            "unresolved: pending once, never retired"
        );
    } else {
        assert_eq!(
            (events(&f, "retired"), events(&f, "pending")),
            (1, 0),
            "removed only with both facts: retired once"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_terminal_turn_through_the_real_observer_invalidates_before_the_revoke_and_a_closing_slot_cannot_be_promoted(
) {
    let f = fixture();
    let id = open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap()
        .binding
        .session_id;
    let request = f.grants.request.lock().unwrap().clone().unwrap();
    let observer = real_observer(&f.runtime);
    observer
        .observe(HarnessEventEnvelope {
            event_id: "turn-finished".into(),
            session_id: Some(id.clone()),
            binding_generation: Some(1),
            exec_turn_id: Some("turn-1".into()),
            runtime: None,
            sequence: 1,
            at: 200,
            event: HarnessEvent::TurnEvent(TurnEvent {
                kind: "turn".into(),
                native_turn_id: "native-turn-1".into(),
                status: TurnEventStatus::Completed,
            }),
        })
        .unwrap();
    assert!(!f.runtime.canvas_session_is_admitted(&request));
    assert_eq!(*f.grants.revoked.lock().unwrap(), vec![id.clone()]);
    assert_eq!(
        *f.grants.seen.lock().unwrap(),
        vec![false],
        "revoke ran after the flip, outside the observer's lock"
    );
    assert!(
        f.runtime.scoped_sessions.lock().unwrap().contains_key(&id),
        "a terminal turn invalidates; close still owns capacity"
    );
    assert!(
        !f.runtime
            .promote_canvas_ready(&id, &account(), &running_bridge(&f)),
        "Closing never returns to Ready"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn ready_controls_never_boot_a_replacement_and_a_vacant_state_alone_never_authorizes_reclamation(
) {
    let f = fixture();
    let id = open_canvas_session(f.runtime.clone(), open(&f, far()))
        .await
        .unwrap()
        .binding
        .session_id;
    let bridge = running_bridge(&f);
    *f.runtime.state.lock().unwrap() = RuntimeState::Vacant;
    let sent = send_canvas_session_text(
        f.runtime.clone(),
        &account(),
        "thread-1",
        "project-1",
        "run-1",
        &id,
        "hello".into(),
        None,
    )
    .await;
    assert_eq!(sent.unwrap_err().code, "scoped_session_unavailable");
    assert!(
        matches!(&*f.runtime.state.lock().unwrap(), RuntimeState::Vacant),
        "send never boots or adopts another epoch"
    );
    bridge.shutdown();
    close_canvas_session(f.runtime.clone(), "user-1", &retained(&id))
        .await
        .unwrap();
    assert!(f.runtime.scoped_sessions.lock().unwrap().is_empty());
    assert_eq!(events(&f, "retired"), 1);
    assert!(
        lines(&f, "closes.jsonl").is_empty(),
        "no close was sent to a bridge that is not the running one"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_slot_that_was_never_enqueued_closes_by_removal_without_touching_the_host() {
    let f = fixture();
    let ledger = std::sync::Arc::new(CleanupLedger::new());
    let mut binding = CanvasBinding::starting(
        7,
        "thread-1".into(),
        "project-1".into(),
        "run-1".into(),
        crate::SubscriberId::from_authorized_host_id("native-1".into()),
        far(),
    );
    binding.cleanup = ledger;
    f.runtime.scoped_sessions.lock().unwrap().insert(
        "s-never".into(),
        ScopedSessionOwnership {
            user_id: "user-1".into(),
            owner_id: "canvas:project-1".into(),
            harness_id: "codex".into(),
            kind: ScopedSessionKind::Canvas,
            pending_decisions: HashMap::new(),
            canvas: Some(binding),
        },
    );
    close_canvas_session_bounded(
        f.runtime.clone(),
        "user-1",
        &retained("s-never"),
        std::time::Duration::from_millis(200),
    )
    .await
    .unwrap();
    assert!(f.runtime.scoped_sessions.lock().unwrap().is_empty());
    assert_eq!(events(&f, "retired"), 1);
    assert!(
        lines(&f, "closes.jsonl").is_empty(),
        "no session create was ever enqueued, so there is nothing to close"
    );
}
