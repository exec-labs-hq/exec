//! Canvas behavior of the decision owner is a NEW port (`record_decision_event`, `begin_canvas_response`).
//! The Document and MemoryLesson cases are CONTROLS that pass before AND after the change: they assert
//! unchanged behavior and are not offered as fail-before-fix proofs. Fixtures mirror the existing
//! `tests.rs` helpers, which are private to that file.
use std::time::{Duration, Instant};

use super::super::canvas_binding::CanvasBinding;
use super::super::canvas_types::CanvasStartControl;
use super::*;

fn owner(kind: ScopedSessionKind, canvas: bool) -> ScopedSessionOwnership {
    ScopedSessionOwnership {
        user_id: "user".into(),
        owner_id: "canvas:project".into(),
        harness_id: "codex".into(),
        kind,
        pending_decisions: HashMap::new(),
        canvas: canvas.then(|| {
            CanvasBinding::starting(
                1,
                "thread".into(),
                "project".into(),
                "run".into(),
                crate::SubscriberId::from_authorized_host_id("native".into()),
                CanvasStartControl::new(Instant::now() + Duration::from_secs(30)),
            )
        }),
    }
}

fn approval() -> protocol::HarnessEvent {
    serde_json::from_value(serde_json::json!({
        "kind": "approval_request", "nativeRequestId": "request", "title": "Edit canvas",
        "summary": "Write the canvas", "options": [
            {"id": "once", "label": "Allow once", "allows": true},
            {"id": "deny", "label": "Deny", "allows": false}
        ]
    }))
    .unwrap()
}

fn terminal() -> protocol::HarnessEvent {
    serde_json::from_value(serde_json::json!({
        "kind": "error", "failure": {"code": "timeout", "message": "Timed out", "retryable": true}
    }))
    .unwrap()
}

fn question(id: &str) -> protocol::HarnessEvent {
    serde_json::from_value(
        serde_json::json!({"kind": "question", "nativeRequestId": id, "prompt": "Continue?"}),
    )
    .unwrap()
}

#[test]
fn a_canvas_slot_records_and_answers_a_decision_from_the_observed_options_only() {
    let mut canvas = owner(ScopedSessionKind::Canvas, true);
    record_decision_event(&mut canvas, &approval()).unwrap();
    assert!(begin_canvas_response(
        &mut canvas,
        "request",
        &serde_json::json!({"decision": "always"})
    )
    .is_err());
    let answer = serde_json::json!({"decision": "deny", "allow": true});
    let forwarded = begin_canvas_response(&mut canvas, "request", &answer).unwrap();
    assert_eq!(
        forwarded,
        serde_json::json!({"decision": "deny", "allow": false})
            .as_object()
            .unwrap()
            .clone(),
        "the renderer cannot change permission"
    );
    assert!(
        begin_canvas_response(
            &mut canvas,
            "request",
            &serde_json::json!({"decision": "once"})
        )
        .is_err(),
        "single flight"
    );
}

#[test]
fn the_document_path_can_never_claim_or_record_for_a_canvas_slot_and_vice_versa() {
    let mut canvas = owner(ScopedSessionKind::Canvas, true);
    record_decision_event(&mut canvas, &approval()).unwrap();
    assert!(
        begin_response(
            &mut canvas,
            "request",
            &serde_json::json!({"decision": "once"})
        )
        .is_err(),
        "the Document gate refuses a Canvas slot"
    );
    let mut untouched = owner(ScopedSessionKind::Canvas, true);
    record_document_event(&mut untouched, &approval()).unwrap();
    assert!(
        untouched.pending_decisions.is_empty(),
        "record_document_event keeps its Document-only gate"
    );
    let mut document = owner(ScopedSessionKind::Document, false);
    record_document_event(&mut document, &approval()).unwrap();
    assert!(begin_canvas_response(
        &mut document,
        "request",
        &serde_json::json!({"decision": "once"})
    )
    .is_err());
    assert!(
        begin_response(
            &mut document,
            "request",
            &serde_json::json!({"decision": "once"})
        )
        .is_ok(),
        "control: the Document path still works"
    );
}

#[test]
fn a_memory_lesson_slot_is_untouched_by_either_path() {
    let mut lesson = owner(ScopedSessionKind::MemoryLesson, false);
    record_decision_event(&mut lesson, &approval()).unwrap();
    record_document_event(&mut lesson, &approval()).unwrap();
    assert!(lesson.pending_decisions.is_empty());
    assert!(begin_canvas_response(
        &mut lesson,
        "request",
        &serde_json::json!({"decision": "once"})
    )
    .is_err());
    assert!(begin_response(
        &mut lesson,
        "request",
        &serde_json::json!({"decision": "once"})
    )
    .is_err());
}

#[test]
fn a_terminal_event_clears_canvas_decisions_and_the_existing_bounds_apply() {
    let mut canvas = owner(ScopedSessionKind::Canvas, true);
    record_decision_event(&mut canvas, &approval()).unwrap();
    record_decision_event(&mut canvas, &terminal()).unwrap();
    assert!(canvas.pending_decisions.is_empty());
    for index in 0..MAX_PENDING_DECISIONS {
        record_decision_event(&mut canvas, &question(&format!("q{index}"))).unwrap();
    }
    assert!(
        record_decision_event(&mut canvas, &question("excess")).is_err(),
        "the 65th decision is refused and clears the set"
    );
    assert!(canvas.pending_decisions.is_empty());
}
