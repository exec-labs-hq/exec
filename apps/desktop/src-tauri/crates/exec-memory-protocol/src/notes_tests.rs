use crate::*;
#[test]
fn historical_get_deserializes_without_checkout() {
    let op: MemoryOp = serde_json::from_str(
        r#"{"action":"get_memory","payload":{"memory_id":"mem_old","project_id":null}}"#,
    )
    .unwrap();
    assert!(matches!(op, MemoryOp::GetMemory { checkout: None, .. }));
}
#[test]
fn checked_write_and_continuation_round_trip_without_losing_preconditions() {
    let context = CheckedWrite {
        checkout: Some(CheckoutContext {
            project_id: "proj_abc".into(),
            root_path: "/repo/branch".into(),
            session_id: Some("session".into()),
        }),
        read_ref: Some(NoteReadRef {
            read_token: "opaque".into(),
            revision: 3,
            content_hash: "123".into(),
        }),
        operation_id: "op_retry".into(),
        dry_run: false,
    };
    let op = MemoryOp::IntakeContinue {
        context: Some(context.clone()),
        state: StepState(serde_json::json!({"test":true})),
        result: Err(JudgeError::Unavailable),
    };
    let decoded: MemoryOp = serde_json::from_slice(&serde_json::to_vec(&op).unwrap()).unwrap();
    assert_eq!(decoded, op);
    if let MemoryOp::IntakeContinue {
        context: Some(restored),
        ..
    } = decoded
    {
        assert_eq!(restored, context);
    } else {
        panic!("context disappeared")
    }
}
#[test]
fn retrieve_defaults_are_active_and_do_not_expand_exact_read_scope() {
    let request: RetrieveRequest = serde_json::from_str(r#"{"id":"mem_a"}"#).unwrap();
    assert_eq!(request.status, RetrievalStatus::Active);
    assert_eq!(request.scope, RetrievalScope::All);
    assert_eq!(request.detail, RetrievalDetail::Snippet);
}

#[test]
fn owned_health_round_trips_and_success_or_denial_never_echoes_the_nonce() {
    let nonce = "private-owner-nonce";
    let request = MemoryRequest {
        version: MEMORY_PROTOCOL_VERSION,
        request_id: "owner-check".into(),
        deadline_ms: 100,
        op: MemoryOp::OwnedHealth {
            owner_token: nonce.into(),
        },
    };
    assert_eq!(
        serde_json::from_slice::<MemoryRequest>(&serde_json::to_vec(&request).unwrap()).unwrap(),
        request
    );
    for result in [
        Ok(MemoryResult::Health(ServiceHealth::Ready)),
        Err(MemoryProtocolError::Unauthorized(
            "Memory belongs to another Exec process".into(),
        )),
    ] {
        let response = MemoryResponse {
            request_id: request.request_id.clone(),
            result,
        };
        let encoded = serde_json::to_string(&response).unwrap();
        assert!(!encoded.contains(nonce));
        assert!(!encoded.contains("owner_token"));
        assert_eq!(
            serde_json::from_str::<MemoryResponse>(&encoded).unwrap(),
            response
        );
    }
}

#[test]
fn note_read_operations_round_trip_the_host_checkout_and_all_filters() {
    let checkout = CheckoutContext {
        project_id: "proj_abc".into(),
        root_path: "/repo/worktree".into(),
        session_id: Some("session-abc".into()),
    };
    let request = RetrieveRequest {
        query: Some("setup".into()),
        task: Some("build".into()),
        project_id: Some(checkout.project_id.clone()),
        labels: vec!["workflow".into()],
        id: Some("mem_abc".into()),
        path: None,
        scope: RetrievalScope::Project,
        status: RetrievalStatus::Archived,
        updated_since: Some("2026-10-08T00:00:00Z".into()),
        sort: RetrievalSort::Recent,
        limit: Some(20),
        cursor: Some("opaque-page".into()),
        detail: RetrievalDetail::Full,
    };
    for op in [
        MemoryOp::Retrieve {
            request,
            checkout: Some(checkout.clone()),
        },
        MemoryOp::NotesOverview {
            scope: RetrievalScope::All,
            project_id: None,
            checkout: Some(checkout),
        },
    ] {
        assert_eq!(
            serde_json::from_slice::<MemoryOp>(&serde_json::to_vec(&op).unwrap()).unwrap(),
            op
        );
    }
}

#[test]
fn retrieve_and_overview_results_round_trip_read_refs_content_and_lane_counts() {
    let note = RetrievedNote {
        id: "mem_abc".into(),
        scope: RetrievalScope::Project,
        path: "/repo/.exec/memory/rule-abc.md".into(),
        read_token: "opaque-read-reference".into(),
        content_hash: "a".repeat(64),
        title: "Rule".into(),
        labels: vec!["workflow".into()],
        applies_when: Some("When building".into()),
        revision: 4,
        created: "2026-10-08T00:00:00Z".into(),
        updated: "2026-10-08T00:00:00Z".into(),
        status: MemoryStatus::Archived,
        snippet: None,
        lines: Some(vec!["A complete lesson".into()]),
        score: 0.5,
    };
    let retrieve = MemoryResult::Retrieve(RetrievePage {
        items: vec![note],
        total: 2,
        truncated: true,
        next_cursor: Some("next".into()),
        mode: "exact".into(),
    });
    let overview = MemoryResult::NotesOverview(NotesOverview {
        personal_index: Some(NoteIndex {
            path: "/personal/MEMORY.md".into(),
            text: "## Index\n".into(),
        }),
        project_index: None,
        personal_counts: LaneCounts {
            active: 1,
            archived: 2,
            superseded: 3,
            overflow: 4,
        },
        project_counts: LaneCounts::default(),
        unreadable: vec![UnreadableNote {
            path: "/personal/invalid.md".into(),
            reason: "Unknown format".into(),
        }],
        project_id: None,
        project_root: None,
        incomplete: true,
    });
    for result in [retrieve, overview] {
        let response = MemoryResponse {
            request_id: "note-read".into(),
            result: Ok(result),
        };
        let encoded = serde_json::to_string(&response).unwrap();
        assert!(!encoded.contains("\"snippet\""));
        assert_eq!(
            serde_json::from_str::<MemoryResponse>(&encoded).unwrap(),
            response
        );
    }
    assert_eq!(MAX_FRAME_BYTES, 4 * 1024 * 1024);
}
