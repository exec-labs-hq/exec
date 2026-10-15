use exec_memory_protocol::limits::*;
use exec_memory_protocol::requests::*;
use exec_memory_protocol::responses::*;
use exec_memory_protocol::types::*;
use exec_memory_protocol::version::*;

#[test]
fn test_version_compatibility() {
    assert!(is_compatible(MEMORY_PROTOCOL_VERSION));
    assert!(!is_compatible(MEMORY_PROTOCOL_VERSION + 1));
    assert!(!is_compatible(0));
}

#[test]
fn test_request_serialization_roundtrip() {
    let req = MemoryRequest {
        version: MEMORY_PROTOCOL_VERSION,
        request_id: "req-123".into(),
        deadline_ms: DEFAULT_REQUEST_DEADLINE_MS,
        op: MemoryOp::Search {
            checkout: None,
            query: "ECONNRESET npm".into(),
            task: None,
            project_id: Some("proj-vox".into()),
            labels: vec!["failure-fix".into()],
            status: Some(MemoryStatus::Active),
            include_global: true,
            limit: Some(5),
        },
    };

    let serialized = serde_json::to_string(&req).expect("serialize request");
    let deserialized: MemoryRequest =
        serde_json::from_str(&serialized).expect("deserialize request");

    assert_eq!(req, deserialized);
}

#[test]
fn test_response_serialization_roundtrip() {
    let page = MemorySearchPage {
        results: vec![MemorySearchResultItem {
            path: None,
            read_ref: None,
            memory_id: "mem-456".into(),
            title: "Check project proxy before npm retry".into(),
            body: "Do not retry blindly.".into(),
            labels: vec!["failure-fix".into()],
            applies_when: Some("when npm returns ECONNRESET".into()),
            scope: MemoryScopeKind::Project,
            scope_id: Some("proj-vox".into()),
            project_name: Some("vox".into()),
            why_matched: vec!["ECONNRESET".into(), "npm".into()],
            updated_at: 1720000000,
            score: 0.85,
        }],
        next_cursor: None,
        truncated: false,
        total_matches: 1,
        refine_hint: None,
        known_labels: vec!["failure-fix".into()],
        reranked: false,
        project: None,
    };
    let resp = MemoryResponse {
        request_id: "req-123".into(),
        result: Ok(MemoryResult::Search(page.clone())),
    };

    let serialized = serde_json::to_string(&resp).expect("serialize response");
    let deserialized: MemoryResponse =
        serde_json::from_str(&serialized).expect("deserialize response");

    assert_eq!(resp, deserialized);
}

#[test]
fn test_new_shared_types_roundtrip() {
    use exec_memory_protocol::*;

    let outcome = RememberOutcome::NeedsDecision {
        similar: vec![SimilarMemory {
            path: None,
            read_ref: None,
            id: "mem_1".into(),
            title: "Use pnpm".into(),
            first_lines: vec!["Use pnpm.".into()],
            labels: vec!["pnpm".into()],
            status: MemoryStatus::Active,
            archived_at: None,
        }],
    };
    let json = serde_json::to_string(&outcome).unwrap();
    assert_eq!(
        serde_json::from_str::<RememberOutcome>(&json).unwrap(),
        outcome
    );

    let refused = RememberOutcome::Refused {
        reason: RefusedReason::InvalidForm("title is required".into()),
    };
    let json = serde_json::to_string(&refused).unwrap();
    assert_eq!(
        serde_json::from_str::<RememberOutcome>(&json).unwrap(),
        refused
    );

    let request = JudgeRequest {
        rubric_id: "intake".into(),
        rubric_hash: "h".into(),
        resolved_model: "provider:decide-v1".into(),
        cache_key: "k".into(),
        state: serde_json::json!({"a": 1}),
        questions: vec![(
            "sensitive".into(),
            QuestionSpec::Noul {
                instructions: "x".into(),
                criteria: Some(("t".into(), "f".into())),
            },
        )],
    };
    let step = IntakeStep::NeedsJudge {
        state: StepState(serde_json::json!({"draft": {}})),
        request,
    };
    let json = serde_json::to_string(&step).unwrap();
    assert_eq!(serde_json::from_str::<IntakeStep>(&json).unwrap(), step);
    assert!(StepState(serde_json::json!({"x": "y"})).within_limit());

    let result = StageResult::Judge(Err(JudgeError::SignedOut));
    let json = serde_json::to_string(&result).unwrap();
    assert_eq!(serde_json::from_str::<StageResult>(&json).unwrap(), result);

    let actor = Actor::agent(Some("codex".into()));
    let json = serde_json::to_string(&(actor.clone(), Via::Mcp)).unwrap();
    assert_eq!(
        serde_json::from_str::<(Actor, Via)>(&json).unwrap(),
        (actor, Via::Mcp)
    );
}

#[test]
fn test_protocol_version_and_limits_for_memory_v2() {
    assert_eq!(exec_memory_protocol::MEMORY_PROTOCOL_VERSION, 13);
    assert_eq!(exec_memory_protocol::MAX_SEARCH_RESULTS, 20);
    assert_eq!(exec_memory_protocol::MAX_SEARCH_RESPONSE_BYTES, 32 * 1024);
}

#[test]
fn curation_report_token_roundtrips() {
    use exec_memory_protocol::{CurationStep, JudgeError, Stage, StageResult};

    let op = MemoryOp::CurationReport {
        job_id: "job-1".into(),
        stage: Stage::L1,
        report_token: "lease-1".into(),
        result: StageResult::Judge(Err(JudgeError::Timeout)),
    };
    let json = serde_json::to_string(&op).unwrap();
    assert_eq!(serde_json::from_str::<MemoryOp>(&json).unwrap(), op);

    let step = CurationStep::Write {
        job_id: "job-2".into(),
        report_token: "lease-2".into(),
        request: exec_memory_protocol::WriterRequest {
            job_id: "job-2".into(),
            story: serde_json::json!({}),
            similar: vec![],
            route: vec![],
        },
    };
    let json = serde_json::to_string(&step).unwrap();
    assert_eq!(serde_json::from_str::<CurationStep>(&json).unwrap(), step);
}

#[test]
fn curation_availability_roundtrips() {
    let op = MemoryOp::HasCurationWork;
    let json = serde_json::to_string(&op).unwrap();
    assert_eq!(serde_json::from_str::<MemoryOp>(&json).unwrap(), op);

    let response = MemoryResponse {
        request_id: "curation-ready".into(),
        result: Ok(MemoryResult::CurationWorkAvailable(true)),
    };
    let json = serde_json::to_string(&response).unwrap();
    assert_eq!(
        serde_json::from_str::<MemoryResponse>(&json).unwrap(),
        response
    );
}

#[test]
fn every_writer_unavailable_reason_round_trips_through_its_stored_code() {
    use exec_memory_protocol::WriterUnavailable::*;
    let all = [
        NotInstalled,
        Disabled,
        SignedOut,
        NoCredits,
        TimedOut,
        Failed,
        Unsupported,
        AccountChanged,
    ];
    let mut codes = std::collections::HashSet::new();
    for reason in all {
        assert_eq!(
            exec_memory_protocol::WriterUnavailable::from_code(reason.code()),
            Some(reason)
        );
        assert!(codes.insert(reason.code()), "codes are unique");
    }
    assert_eq!(
        exec_memory_protocol::WriterUnavailable::from_code("bad_output"),
        None
    );
}

#[test]
fn create_memory_request_and_response_roundtrip() {
    use exec_memory_protocol::{Actor, RawDraft};

    let req = MemoryRequest {
        version: MEMORY_PROTOCOL_VERSION,
        request_id: "req-create-1".into(),
        deadline_ms: DEFAULT_REQUEST_DEADLINE_MS,
        op: MemoryOp::CreateMemory {
            operation_id: "op-create-1".into(),
            draft: RawDraft {
                title: "Use pnpm".into(),
                lines: vec!["Run pnpm install.".into()],
                labels: vec!["pnpm".into()],
                applies_when: Some("When installing dependencies".into()),
                refs: vec!["package.json".into()],
                scope_kind: MemoryScopeKind::Project,
                scope_id: Some("proj_1234567890abcdef".into()),
            },
        },
    };
    let json = serde_json::to_string(&req).unwrap();
    assert_eq!(serde_json::from_str::<MemoryRequest>(&json).unwrap(), req);

    let missing_op_id = serde_json::json!({
        "action": "create_memory",
        "payload": {
            "draft": {
                "title": "Use pnpm",
                "lines": ["Run pnpm install."],
                "scope_kind": "user_global"
            }
        }
    });
    assert!(serde_json::from_value::<MemoryOp>(missing_op_id).is_err());

    let record = MemoryRecord {
        path: Some("/tmp/mem.md".into()),
        read_ref: None,
        id: "mem_123".into(),
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some("proj_1234567890abcdef".into()),
        title: "Use pnpm".into(),
        body: "Run pnpm install.".into(),
        labels: vec!["pnpm".into()],
        applies_when: Some("When installing dependencies".into()),
        refs: vec!["package.json".into()],
        status: MemoryStatus::Active,
        revision: 1,
        confirmed_count: 0,
        archived_at: None,
        superseded_by: None,
        created_by: Actor::user(),
        helpful_count: 0,
        harmful_count: 0,
        created_at: 1720000000,
        updated_at: 1720000000,
        last_used_at: None,
    };
    let resp = MemoryResponse {
        request_id: "req-create-1".into(),
        result: Ok(MemoryResult::CreateMemory(record)),
    };
    let resp_json = serde_json::to_string(&resp).unwrap();
    assert_eq!(
        serde_json::from_str::<MemoryResponse>(&resp_json).unwrap(),
        resp
    );
}
