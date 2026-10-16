//! Owning specification tests for Canvas admission, eligibility, capacity and singleton (contracts 12.4.1
//! and 12.4.2). NEW ports: these are not fail-before-fix proofs. No process is started; the live-bridge
//! cases are in `open_tests.rs` and `close_tests.rs`.
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use super::super::*;
use super::support::*;

#[test]
fn a_starting_slot_is_admitted_only_while_its_own_control_is_live_and_never_for_effects() {
    let r = plain();
    let control = live();
    insert(
        &r,
        "s1",
        slot(
            "project-1",
            ScopedSessionKind::Canvas,
            Some(CanvasPhase::Starting(control.clone())),
        ),
    );
    assert!(r.canvas_session_is_admitted(&request("s1")));
    assert!(
        !r.canvas_session_is_ready(&request("s1")),
        "Starting never authorizes an effect"
    );
    control.cancel();
    assert!(!r.canvas_session_is_admitted(&request("s1")));
    let expired = CanvasStartControl::new(Instant::now() - Duration::from_millis(1));
    insert(
        &r,
        "s2",
        slot(
            "project-1",
            ScopedSessionKind::Canvas,
            Some(CanvasPhase::Starting(expired)),
        ),
    );
    assert!(!r.canvas_session_is_admitted(&request("s2")));
}

#[test]
fn every_exact_field_and_the_slot_kind_must_match() {
    let r = plain();
    insert(
        &r,
        "s1",
        slot(
            "project-1",
            ScopedSessionKind::Canvas,
            Some(CanvasPhase::Starting(live())),
        ),
    );
    insert(
        &r,
        "doc",
        slot("project-1", ScopedSessionKind::Document, None),
    );
    insert(
        &r,
        "lesson",
        slot("project-1", ScopedSessionKind::MemoryLesson, None),
    );
    assert!(r.canvas_session_is_admitted(&request("s1")));
    let edits: [fn(&mut CanvasMcpGrantRequest); 6] = [
        |q| q.account.user_id = "user-2".into(),
        |q| q.account.epoch = 8,
        |q| q.thread_id = "t2".into(),
        |q| q.project_id = "project-2".into(),
        |q| q.run_id = "run-2".into(),
        |q| q.harness_session_id = "missing".into(),
    ];
    for edit in edits {
        let mut altered = request("s1");
        edit(&mut altered);
        assert!(!r.canvas_session_is_admitted(&altered));
    }
    assert!(!r.canvas_session_is_admitted(&request("doc")));
    assert!(!r.canvas_session_is_admitted(&request("lesson")));
}

#[test]
fn closing_missing_and_poisoned_owners_refuse() {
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
    assert!(!r.canvas_session_is_admitted(&request("s1")));
    let map = r.scoped_sessions.clone();
    let _ = std::thread::spawn(move || {
        let _held = map.lock().unwrap();
        panic!("poison");
    })
    .join();
    assert!(!r.canvas_session_is_admitted(&request("s1")));
}

#[test]
fn a_ready_slot_needs_a_running_user_bridge_that_is_the_exact_stored_weak() {
    let r = plain();
    let mut ready = slot(
        "project-1",
        ScopedSessionKind::Canvas,
        Some(CanvasPhase::Ready),
    );
    ready.canvas.as_mut().unwrap().bridge = Some(Weak::<HarnessHostBridge>::new());
    insert(&r, "s1", ready);
    assert!(!r.canvas_session_is_admitted(&request("s1")), "Vacant host");
    *r.state.lock().unwrap() = RuntimeState::Starting;
    assert!(
        !r.canvas_session_is_admitted(&request("s1")),
        "Starting host"
    );
    insert(
        &r,
        "s2",
        slot(
            "project-1",
            ScopedSessionKind::Canvas,
            Some(CanvasPhase::Ready),
        ),
    );
    *r.state.lock().unwrap() = RuntimeState::Vacant;
    assert!(
        !r.canvas_session_is_admitted(&request("s2")),
        "Ready with no recorded bridge is never admitted"
    );
}

#[test]
fn invalidating_a_starting_slot_cancels_the_shared_control_before_closing_and_before_the_revoke() {
    let grants = Arc::new(Grants::default());
    let r = runtime(grants.clone(), Arc::default());
    let control = live();
    let held_by_the_transport = control.clone();
    insert(
        &r,
        "s1",
        slot(
            "project-1",
            ScopedSessionKind::Canvas,
            Some(CanvasPhase::Starting(control.clone())),
        ),
    );
    *grants.watch.lock().unwrap() = Some((Arc::downgrade(&r), request("s1"), control));
    let invalid = r
        .invalidate_canvas_slot("s1")
        .expect("first invalidation owns the revoke obligation");
    assert!(
        !held_by_the_transport.is_live(),
        "the transport's flag is dead the moment the slot is invalidated"
    );
    assert!(r.invalidate_canvas_slot("s1").is_none(), "idempotent");
    r.canvas_mcp.revoke_session(&invalid.harness_session_id);
    assert_eq!(
        *grants.observed.lock().unwrap(),
        vec![(false, false)],
        "an invalid slot, a dead control, free locks"
    );
    assert!(
        r.scoped_sessions.lock().unwrap().contains_key("s1"),
        "capacity and singleton stay occupied"
    );
}

#[tokio::test]
async fn unknown_and_empty_refuse_before_any_slot_grant_or_host() {
    let grants = Arc::new(Grants::default());
    let r = runtime(grants.clone(), Arc::default());
    for harness in ["not_a_harness", "Pi"] {
        let error = open_canvas_session(r.clone(), open_request(harness, live()))
            .await
            .unwrap_err();
        assert_eq!(error.code, "unsupported_capability", "{harness}");
        assert_eq!(
            error.message,
            "Canvas is not available for this agent yet. Choose another agent."
        );
    }
    let empty = open_canvas_session(r.clone(), open_request("", live()))
        .await
        .unwrap_err();
    assert_eq!(empty.code, "invalid_harness");
    assert!(
        r.scoped_sessions.lock().unwrap().is_empty() && grants.issued.lock().unwrap().is_empty()
    );
    assert!(
        matches!(&*r.state.lock().unwrap(), RuntimeState::Vacant),
        "no Host was ever requested"
    );
    assert!(CANVAS_HARNESS_SUPPORT
        .iter()
        .any(|row| row.id == "pi" && row.verified));
}

#[tokio::test]
async fn sixteen_slots_hold_and_the_seventeenth_refuses_without_evicting_a_live_grant() {
    let r = plain();
    for index in 0..MAX_ACTIVE_SCOPED_SESSIONS {
        let project = format!("p{index}");
        let phase = Some(CanvasPhase::Starting(live()));
        insert(
            &r,
            &format!("s{index}"),
            slot(&project, ScopedSessionKind::Canvas, phase),
        );
    }
    let error = open_canvas_session(r.clone(), open_request("codex", live()))
        .await
        .unwrap_err();
    assert_eq!(error.code, "scoped_session_capacity");
    assert_eq!(
        r.scoped_sessions.lock().unwrap().len(),
        MAX_ACTIVE_SCOPED_SESSIONS
    );
}

#[tokio::test]
async fn a_closing_slot_still_occupies_the_project_singleton_and_is_refused_before_any_grant() {
    let grants = Arc::new(Grants::default());
    let r = runtime(grants.clone(), Arc::default());
    insert(
        &r,
        "old",
        slot(
            "project-1",
            ScopedSessionKind::Canvas,
            Some(CanvasPhase::Closing),
        ),
    );
    let error = open_canvas_session(r.clone(), open_request("codex", live()))
        .await
        .unwrap_err();
    assert_eq!(error.code, "canvas_session_active");
    assert_eq!(
        error.message,
        "An agent is already working on this canvas. Wait for it to finish."
    );
    assert!(error.retryable);
    assert!(
        grants.issued.lock().unwrap().is_empty(),
        "refused before issue"
    );
}

#[tokio::test]
async fn a_failed_issue_and_a_cancelled_control_release_the_slot_before_any_host_is_requested() {
    let grants = Arc::new(Grants::default());
    grants.fail.store(true, Ordering::SeqCst);
    let r = runtime(grants.clone(), Arc::default());
    assert!(
        open_canvas_session(r.clone(), open_request("codex", live()))
            .await
            .is_err()
    );
    assert!(
        r.scoped_sessions.lock().unwrap().is_empty(),
        "the slot is released when issue fails"
    );
    let cancelled = live();
    cancelled.cancel();
    let error = open_canvas_session(r.clone(), open_request("codex", cancelled))
        .await
        .unwrap_err();
    assert_eq!(error.code, "canvas_start_timeout");
    assert!(r.scoped_sessions.lock().unwrap().is_empty());
    assert!(
        matches!(&*r.state.lock().unwrap(), RuntimeState::Vacant),
        "no Host boot, so no session.create"
    );
}
