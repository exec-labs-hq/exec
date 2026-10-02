use exec_memory_protocol::limits::*;
use exec_memory_protocol::requests::*;
use exec_memory_protocol::responses::*;
use exec_memory_protocol::types::*;
use exec_memory_protocol::version::*;
use exec_memory_protocol::{JudgeError, SearchStep, StepState};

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
            query: "ECONNRESET npm".into(),
            task: None,
            project_id: Some("proj-vox".into()),
            labels: vec!["failure-fix".into()],
            status: Some(MemoryStatus::Active),
            include_global: true,
            limit: Some(5),
            judge_model: Some("provider:decide-v1".into()),
        },
    };

    let serialized = serde_json::to_string(&req).expect("serialize request");
    let deserialized: MemoryRequest =
        serde_json::from_str(&serialized).expect("deserialize request");

    assert_eq!(req, deserialized);
}

#[test]
fn agent_search_continuation_roundtrips_with_a_judge_failure() {
    let op = MemoryOp::SearchFinish {
        state: StepState(serde_json::json!({"page": {"reranked": false}})),
        result: Err(JudgeError::Timeout),
    };
    let json = serde_json::to_string(&op).unwrap();
    assert_eq!(serde_json::from_str::<MemoryOp>(&json).unwrap(), op);
}

#[test]
fn test_response_serialization_roundtrip() {
    let page = MemorySearchPage {
        results: vec![MemorySearchResultItem {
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

    let stepped = MemoryResponse {
        request_id: "req-124".into(),
        result: Ok(MemoryResult::SearchStep(SearchStep::Done { page })),
    };
    let serialized = serde_json::to_string(&stepped).expect("serialize search step");
    let deserialized: MemoryResponse = serde_json::from_str(&serialized).expect("deserialize");
    assert_eq!(stepped, deserialized);
}

#[test]
fn test_new_shared_types_roundtrip() {
    use exec_memory_protocol::*;

    let outcome = RememberOutcome::NeedsDecision {
        similar: vec![SimilarMemory {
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
    assert_eq!(exec_memory_protocol::MEMORY_PROTOCOL_VERSION, 11);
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
