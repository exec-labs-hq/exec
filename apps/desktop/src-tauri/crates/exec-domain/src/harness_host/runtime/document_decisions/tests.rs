use super::*;

fn owner() -> ScopedSessionOwnership {
    ScopedSessionOwnership {
        user_id: "user".into(),
        owner_id: "thread".into(),
        harness_id: "codex".into(),
        kind: ScopedSessionKind::Document,
        pending_decisions: HashMap::new(),
        canvas: None,
    }
}

fn approval() -> protocol::HarnessEvent {
    serde_json::from_value(serde_json::json!({
        "kind": "approval_request", "nativeRequestId": "request", "title": "Edit notes",
        "summary": "Write the document", "options": [
            {"id": "once", "label": "Allow once", "allows": true},
            {"id": "deny", "label": "Deny", "allows": false}
        ]
    }))
    .unwrap()
}

#[test]
fn response_uses_only_the_observed_options_and_cannot_change_permission() {
    let mut owner = owner();
    record_document_event(&mut owner, &approval()).unwrap();
    assert!(begin_response(
        &mut owner,
        "request",
        &serde_json::json!({"decision": "always"})
    )
    .is_err());
    let response = begin_response(
        &mut owner,
        "request",
        &serde_json::json!({"decision": "deny", "allow": true}),
    )
    .unwrap();
    assert_eq!(
        response,
        serde_json::json!({"decision": "deny", "allow": false})
            .as_object()
            .unwrap()
            .clone()
    );
    assert!(begin_response(
        &mut owner,
        "request",
        &serde_json::json!({"decision": "once"})
    )
    .is_err());
}

#[test]
fn stale_malformed_and_oversized_decisions_do_not_claim_the_request() {
    let mut owner = owner();
    record_document_event(&mut owner, &approval()).unwrap();
    for (id, response) in [
        (
            "missing".to_owned(),
            serde_json::json!({"decision": "once"}),
        ),
        (" ".into(), serde_json::json!({"decision": "once"})),
        ("x".repeat(257), serde_json::json!({"decision": "once"})),
        ("request".into(), serde_json::json!([])),
        (
            "request".into(),
            serde_json::json!({"decision": "once", "padding": "x".repeat(16 * 1024)}),
        ),
    ] {
        assert!(begin_response(&mut owner, &id, &response).is_err());
        assert!(!owner.pending_decisions["request"].responding);
    }
    owner.kind = ScopedSessionKind::MemoryLesson;
    assert!(begin_response(
        &mut owner,
        "request",
        &serde_json::json!({"decision": "once"})
    )
    .is_err());
}

#[test]
fn questions_require_an_answer_and_terminal_events_retire_requests() {
    let mut owner = owner();
    let question = serde_json::from_value(serde_json::json!({
        "kind": "question", "nativeRequestId": "question", "prompt": "Which sections?"
    }))
    .unwrap();
    record_document_event(&mut owner, &question).unwrap();
    assert!(begin_response(&mut owner, "question", &serde_json::json!({"answer": "  "})).is_err());
    let answer = begin_response(
        &mut owner,
        "question",
        &serde_json::json!({"answer": "Two sections"}),
    )
    .unwrap();
    assert_eq!(answer["answer"], "Two sections");
    let terminal = serde_json::from_value(serde_json::json!({
        "kind": "error", "failure": {"code": "timeout", "message": "Timed out", "retryable": true}
    }))
    .unwrap();
    record_document_event(&mut owner, &terminal).unwrap();
    assert!(owner.pending_decisions.is_empty());
}

#[test]
fn decision_capacity_is_bounded_and_duplicate_events_preserve_inflight_response() {
    let mut owner = owner();
    record_document_event(&mut owner, &approval()).unwrap();
    begin_response(
        &mut owner,
        "request",
        &serde_json::json!({"decision": "once"}),
    )
    .unwrap();
    record_document_event(&mut owner, &approval()).unwrap();
    assert!(owner.pending_decisions["request"].responding);
    for index in 1..MAX_PENDING_DECISIONS {
        let question = serde_json::from_value(serde_json::json!({
            "kind": "question", "nativeRequestId": format!("question-{index}"), "prompt": "Continue?"
        })).unwrap();
        record_document_event(&mut owner, &question).unwrap();
    }
    let excess = serde_json::from_value(serde_json::json!({
        "kind": "question", "nativeRequestId": "excess", "prompt": "Continue?"
    }))
    .unwrap();
    assert!(record_document_event(&mut owner, &excess).is_err());
    assert!(owner.pending_decisions.is_empty());
}

#[tokio::test]
async fn foreign_or_unknown_document_sessions_cannot_respond() {
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        std::env::temp_dir().join(format!("document-decisions-{}", Uuid::new_v4())),
        None,
        "test".into(),
    ));
    runtime
        .scoped_sessions
        .lock()
        .unwrap()
        .insert("session".into(), owner());
    for (user, thread, session) in [
        ("other", "thread", "session"),
        ("user", "other", "session"),
        ("user", "thread", "missing"),
    ] {
        let result = respond_document_session(
            runtime.clone(),
            user.into(),
            thread,
            session,
            "request".into(),
            serde_json::json!({"decision": "once"}),
        )
        .await;
        assert_eq!(result.unwrap_err().code, "scoped_session_unavailable");
    }
}
