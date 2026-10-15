//! Clearing and Document isolation for Canvas slots (contracts 12.4.2). NEW ports: specification tests,
//! not fail-before-fix proofs. No process is started; both physical facts come from real `StopWitness`
//! values (the acknowledged one through the test-only constructor).
use super::super::*;
use super::support::*;
use crate::harness_host::bridge::StopWitness;

fn ready_with(project: &str, stop: std::sync::Arc<StopWitness>) -> ScopedSessionOwnership {
    let mut owner = slot(project, ScopedSessionKind::Canvas, Some(CanvasPhase::Ready));
    let binding = owner.canvas.as_mut().unwrap();
    binding.bridge = Some(Weak::<HarnessHostBridge>::new());
    binding.stop = Some(stop);
    owner
}

#[test]
fn clear_removes_only_confirmed_canvas_slots_and_keeps_unresolved_ones_with_one_pending_event() {
    let grants = Arc::new(Grants::default());
    let events = Arc::new(Events::default());
    let r = runtime(grants.clone(), events.clone());
    let control = live();
    insert(
        &r,
        "never",
        slot(
            "p-never",
            ScopedSessionKind::Canvas,
            Some(CanvasPhase::Starting(control.clone())),
        ),
    );
    insert(
        &r,
        "stopped",
        ready_with("p-stopped", StopWitness::acknowledged_for_test()),
    );
    insert(&r, "pending", ready_with("p-pending", StopWitness::new()));
    insert(&r, "doc", slot("p-doc", ScopedSessionKind::Document, None));
    r.clear_scoped_sessions();
    r.clear_scoped_sessions();
    let kept: Vec<String> = r.scoped_sessions.lock().unwrap().keys().cloned().collect();
    assert_eq!(
        kept,
        vec!["pending".to_string()],
        "never-enqueued and both-facts slots go; the unresolved one stays"
    );
    assert!(!control.is_live(), "the start control was cancelled first");
    let revoked = grants.revoked.lock().unwrap().clone();
    assert!(["never", "stopped", "pending"]
        .iter()
        .all(|id| revoked.iter().any(|seen| seen == id)));
    assert!(
        !revoked.iter().any(|id| id == "doc"),
        "Documents just clear as before"
    );
    let published = events.0.lock().unwrap().clone();
    let count = |state: &str, session: &str| {
        published
            .iter()
            .filter(|(name, payload)| {
                name == "canvas_harness_cleanup"
                    && payload["state"] == state
                    && payload["session_id"] == session
            })
            .count()
    };
    assert_eq!(
        (
            count("retired", "never"),
            count("retired", "stopped"),
            count("pending", "pending")
        ),
        (1, 1, 1)
    );
    assert_eq!(
        count("retired", "pending"),
        0,
        "an unresolved slot never claims retirement"
    );
    assert_eq!(
        published[0].1.as_object().unwrap().len(),
        6,
        "the six exact cleanup keys"
    );
}

#[test]
fn document_operations_cannot_see_or_close_a_canvas_slot_even_with_its_owner_id() {
    let r = plain();
    insert(
        &r,
        "s1",
        slot(
            "project-1",
            ScopedSessionKind::Canvas,
            Some(CanvasPhase::Closing),
        ),
    );
    assert!(r
        .require_scoped_session("user-1", "canvas:project-1", "s1")
        .is_err());
    assert!(r
        .require_scoped_session_if_present("user-1", "canvas:project-1", "s1")
        .is_err());
    let closing = super::super::operations::document::document_harness_session_close(
        r.clone(),
        "user-1".into(),
        "canvas:project-1".into(),
        "s1".into(),
    );
    let closed = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(closing);
    assert!(
        closed.is_err(),
        "a renderer-supplied Document id never reaches a Canvas slot"
    );
    assert!(r.scoped_sessions.lock().unwrap().contains_key("s1"));
}
