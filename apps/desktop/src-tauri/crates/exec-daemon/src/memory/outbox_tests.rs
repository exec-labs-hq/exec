use super::*;

fn record(id: &str, harness_id: &str, kind: &str) -> MemoryOutboxRecord {
    MemoryOutboxRecord {
        id: id.into(),
        harness_id: harness_id.into(),
        native_session_id: "session".into(),
        project_id: None,
        event_kind: kind.into(),
        payload_json: "{}".into(),
        enqueued_at: 1,
        status: "pending".into(),
    }
}

#[test]
fn retired_harness_records_are_acknowledged_and_live_agents_are_kept() {
    let store = Store::open_in_memory().unwrap();
    let all = vec![
        record("old-event", "command_code", "event"),
        record("old-hint", "command_code", MEMORY_OUTBOX_COMPLETION_HINT),
        record("muse", "muse_code", "event"),
        record("omp", "omp", "event"),
        record("alias", "antigravity_cli", "event"),
    ];
    for r in &all {
        store.enqueue_memory_outbox(r).unwrap();
    }
    let kept = retain_ingestible(&store, store.fetch_memory_outbox(50).unwrap());
    let mut ids: Vec<_> = kept.iter().map(|r| r.id.as_str()).collect();
    ids.sort();
    assert_eq!(ids, ["alias", "muse", "omp"]);
    let left: Vec<_> = store
        .fetch_memory_outbox(50)
        .unwrap()
        .into_iter()
        .map(|r| r.id)
        .collect();
    assert!(!left.contains(&"old-event".to_string()));
    assert!(!left.contains(&"old-hint".to_string()));
    assert_eq!(left.len(), 3);
}

#[test]
fn only_invalid_requests_are_permanent_ingest_failures() {
    let permanent = ServiceError::new("invalid_request", "Unknown harness", false);
    assert!(is_permanent_ingest_failure(&permanent));
    for code in ["unavailable", "timeout", "internal"] {
        let transient = ServiceError::new(code, "later", true);
        assert!(!is_permanent_ingest_failure(&transient), "{code}");
    }
}

#[test]
fn completion_hint_from_a_repository_path_uses_the_canonical_scope() {
    let temporary = tempfile::tempdir().unwrap();
    std::fs::create_dir(temporary.path().join(".git")).unwrap();
    let path = temporary.path().to_string_lossy().into_owned();
    let canonical = exec_memoryd::scope::resolve_memory_scope(&path).unwrap();
    let record = MemoryOutboxRecord {
        id: "hint".into(),
        harness_id: "codex".into(),
        native_session_id: "session".into(),
        project_id: Some(path),
        event_kind: MEMORY_OUTBOX_COMPLETION_HINT.into(),
        payload_json: "{}".into(),
        enqueued_at: 1000,
        status: "pending".into(),
    };
    assert!(matches!(
        completion_hint_op(&record),
        Some(MemoryOp::MarkCompleted { project_id: Some(project_id), .. }) if project_id == canonical
    ));
}

#[test]
fn completion_record_preserves_vendor_and_project_identity() {
    let record = MemoryOutboxRecord {
        id: "outbox:completion:event-1".into(),
        harness_id: "codex".into(),
        native_session_id: "native-session-1".into(),
        project_id: Some("project-1".into()),
        event_kind: MEMORY_OUTBOX_COMPLETION_HINT.into(),
        payload_json: "{}".into(),
        enqueued_at: 1_000,
        status: "pending".into(),
    };

    assert!(matches!(
        completion_hint_op(&record),
        Some(MemoryOp::MarkCompleted {
            harness_id,
            native_session_id: Some(native_session_id),
            project_id: Some(project_id),
            at_ms: 1_000,
        }) if harness_id == "codex" && native_session_id == "native-session-1" && project_id == "project-1"
    ));
}

#[test]
fn malformed_completion_record_is_not_routed_broadly() {
    let record = MemoryOutboxRecord {
        id: "outbox:completion:event-1".into(),
        harness_id: "codex".into(),
        native_session_id: "".into(),
        project_id: Some("project-1".into()),
        event_kind: MEMORY_OUTBOX_COMPLETION_HINT.into(),
        payload_json: "{}".into(),
        enqueued_at: 1_000,
        status: "pending".into(),
    };

    assert!(completion_hint_op(&record).is_none());
}
