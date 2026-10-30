use super::decoder::{EVENT_KINDS, INBOUND_FRAMES, RESPONSE_OPS};
use super::*;

fn envelope(session: Option<&str>, sequence: i64) -> HarnessEventEnvelope {
    HarnessEventEnvelope {
        binding_generation: session.map(|_| 1),
        event_id: format!("event-{sequence}"),
        session_id: session.map(str::to_string),
        exec_turn_id: None,
        runtime: None,
        sequence,
        at: 1_700_000_000_000,
        event: HarnessEvent::PhaseChangedEvent(PhaseChangedEvent {
            kind: "phase_changed".into(),
            phase: SessionPhase::Working,
        }),
    }
}

#[test]
fn canonical_runtime_metadata_decodes_only_as_scalar_durable_data() {
    let valid = r#"{"t":"event","envelope":{"eventId":"event-1","sessionId":"session-1","sequence":1,"at":1,"runtime":{"v":1,"eventId":"event-1","harnessId":"codex","threadId":"thread-1","createdAt":1,"type":"turn.started","payload":{"status":"started"},"raw":{"source":"vendor_notification","method":"turn/started","metadata":{"status":"started","attempt":1}}},"event":{"kind":"phase_changed","phase":"working"}}}"#;
    assert!(decode(valid).is_ok());

    let unsafe_nested_metadata = r#"{"t":"event","envelope":{"eventId":"event-1","sessionId":"session-1","sequence":1,"at":1,"runtime":{"v":1,"eventId":"event-1","harnessId":"codex","threadId":"thread-1","createdAt":1,"type":"turn.started","payload":{"status":"started"},"raw":{"source":"vendor_notification","metadata":{"content":{"must_not_persist":"vendor payload"}}}},"event":{"kind":"phase_changed","phase":"working"}}}"#;
    assert!(decode(unsafe_nested_metadata).is_err());
}

#[test]
fn malformed_subagent_task_runtime_is_refused_before_sequence_admission() {
    let malformed = r#"{"t":"event","envelope":{"eventId":"task-1","sessionId":"session-1","sequence":1,"at":1,"execTurnId":"turn-1","runtime":{"v":1,"eventId":"task-1","harnessId":"codex","threadId":"thread-1","turnId":"turn-1","createdAt":1,"type":"task.started","payload":{}},"event":{"kind":"usage","inputTokens":0,"outputTokens":0}}}"#;
    assert!(decode(malformed).is_err());

    let valid = r#"{"t":"event","envelope":{"eventId":"task-2","sessionId":"session-1","sequence":1,"at":1,"execTurnId":"turn-1","runtime":{"v":1,"eventId":"task-2","harnessId":"codex","threadId":"thread-1","turnId":"turn-1","createdAt":1,"type":"task.started","payload":{"taskId":"child-1","spawnTurnId":"turn-1","taskLabel":"Implementer","taskStatus":"working"}},"event":{"kind":"usage","inputTokens":0,"outputTokens":0}}}"#;
    assert!(decode(valid).is_ok());
}

#[test]
fn the_first_event_of_a_scope_must_be_sequence_one() {
    let mut guard = SequenceGuard::new();
    assert_eq!(
        guard.accept(&envelope(Some("session-1"), 2)),
        Err(SequenceRejection::Gap {
            expected: 1,
            received: 2
        })
    );
    assert!(guard.accept(&envelope(Some("session-1"), 1)).is_ok());
}

#[test]
fn a_zero_or_negative_sequence_is_refused() {
    let mut guard = SequenceGuard::new();
    assert_eq!(
        guard.accept(&envelope(Some("session-1"), 0)),
        Err(SequenceRejection::NotPositive { received: 0 })
    );
}

#[test]
fn a_replayed_sequence_is_refused_rather_than_rendered_again() {
    let mut guard = SequenceGuard::new();
    guard.accept(&envelope(Some("session-1"), 1)).unwrap();
    guard.accept(&envelope(Some("session-1"), 2)).unwrap();
    assert_eq!(
        guard.accept(&envelope(Some("session-1"), 2)),
        Err(SequenceRejection::Replay {
            expected: 3,
            received: 2
        })
    );
    assert!(guard.accept(&envelope(Some("session-1"), 3)).is_ok());
}

#[test]
fn each_session_and_the_host_scope_are_counted_independently() {
    let mut guard = SequenceGuard::new();
    guard.accept(&envelope(Some("session-1"), 1)).unwrap();
    guard.accept(&envelope(Some("session-2"), 1)).unwrap();
    guard.accept(&envelope(None, 1)).unwrap();
    guard.accept(&envelope(Some("session-1"), 2)).unwrap();
    assert!(guard.accept(&envelope(Some("session-2"), 2)).is_ok());
    assert!(guard.accept(&envelope(None, 2)).is_ok());
}

#[test]
fn forgetting_a_closed_session_lets_a_reused_id_start_over() {
    let mut guard = SequenceGuard::new();
    guard.accept(&envelope(Some("session-1"), 1)).unwrap();
    guard.accept(&envelope(Some("session-1"), 2)).unwrap();
    guard.forget_session("session-1");
    assert!(guard.accept(&envelope(Some("session-1"), 1)).is_ok());
}

#[test]
fn shutdown_interrupt_respond_and_close_jump_the_queue() {
    assert!(is_priority(&host::shutdown()));
    assert!(is_priority(&host::request(
        "1",
        HarnessRequest::SessionInterruptRequest(SessionInterruptRequest {
            op: "session.interrupt".into(),
            session_id: "session-1".into(),
        })
    )));
    assert!(!is_priority(&host::hello()));
    assert!(!is_priority(&host::request(
        "2",
        HarnessRequest::SessionSendRequest(SessionSendRequest {
            exec_turn_id: "turn-1".into(),
            op: "session.send".into(),
            session_id: "session-1".into(),
            text: "fix the bridge".into(),
            effort: None,
        })
    )));
}

#[test]
fn every_frame_round_trips_through_the_wire_format() {
    let frames = vec![
        host::hello(),
        host::shutdown(),
        host::request(
            "req-1",
            HarnessRequest::SessionCreateRequest(SessionCreateRequest {
                custom_mcp_config: None,
                op: "session.create".into(),
                session_id: "conversation-1".into(),
                thread_id: "thread-1".into(),
                harness_id: HarnessId("codex".into()),
                worktree_path: "/Users/example/exec/worktrees/repo/wt-1".into(),
                model_id: Some("gpt-5-codex".into()),
                transcript_protocol: None,
                session_mode: None,
                file_policy: None,
                planning_environment: None,
                mcp_token: None,
            }),
        ),
    ];
    for frame in frames {
        let line = serde_json::to_string(&frame).expect("encode frame");
        assert!(!line.contains('\n'), "NDJSON frames must be one line");
        let decoded: HostToHarnessHost = serde_json::from_str(&line).expect("decode frame");
        assert_eq!(serde_json::to_string(&decoded).unwrap(), line);
    }
}

fn ready_line() -> String {
    r#"{"t":"ready","v":1,"hostVersion":"harness-host/0.1.0","packs":["codex"]}"#.to_string()
}

fn event_line(kind: &str) -> String {
    format!(
        r#"{{"t":"event","envelope":{{"eventId":"e1","sessionId":"s1","sequence":1,"at":1,"event":{{"kind":"{kind}","phase":"working"}}}}}}"#
    )
}

#[test]
fn a_well_formed_inbound_frame_decodes() {
    assert!(matches!(
        decode(&ready_line()).expect("a ready frame must decode"),
        HarnessHostToHost::ReadyMsg(_)
    ));
    assert!(matches!(
        decode(&event_line("phase_changed")).unwrap(),
        HarnessHostToHost::EventMsg(_)
    ));
}

#[test]
fn an_unknown_frame_type_is_rejected_rather_than_coerced() {
    let unknown = r#"{"t":"telepathy","v":1,"hostVersion":"x","packs":[]}"#;
    assert!(serde_json::from_str::<HarnessHostToHost>(unknown).is_ok());
    assert_eq!(
        decode(unknown).expect_err("unknown frames must be rejected"),
        FrameError::UnknownDiscriminant {
            field: "frame type",
            value: "telepathy".into()
        }
    );
}

#[test]
fn an_unknown_event_kind_is_rejected() {
    assert_eq!(
        decode(&event_line("telepathy")).expect_err("unknown kinds must be rejected"),
        FrameError::UnknownDiscriminant {
            field: "event kind",
            value: "telepathy".into()
        }
    );
}

#[test]
fn a_frame_without_a_discriminant_or_with_bad_json_is_rejected() {
    assert_eq!(
        decode(r#"{"v":1}"#).expect_err("a frame needs a discriminant"),
        FrameError::MissingDiscriminant
    );
    assert!(matches!(decode("not json"), Err(FrameError::Malformed(_))));
    assert!(matches!(decode("[1,2,3]"), Err(FrameError::Malformed(_))));
}

#[test]
fn an_oversize_frame_is_refused_before_parsing() {
    let oversize = format!(
        r#"{{"t":"fatal","message":"{}"}}"#,
        "x".repeat(MAX_FRAME_BYTES)
    );
    assert!(matches!(
        decode(&oversize),
        Err(FrameError::TooLarge { .. })
    ));
}

#[test]
fn every_golden_inbound_frame_decodes_in_rust_too() {
    let fixture = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../../packages/core/test/golden/harness-protocol.ndjson"
    ))
    .expect("read the shared harness protocol golden");

    let mut inbound = 0;
    let mut outbound = 0;
    for line in fixture.lines().filter(|line| !line.trim().is_empty()) {
        let frame_type = serde_json::from_str::<serde_json::Value>(line).expect("golden JSON")["t"]
            .as_str()
            .expect("golden frame has a discriminant")
            .to_string();
        if matches!(
            frame_type.as_str(),
            "hello" | "shutdown" | "request" | "content_response"
        ) {
            let decoded: HostToHarnessHost = serde_json::from_str(line).unwrap_or_else(|error| {
                panic!("outbound golden {frame_type} must decode: {error}")
            });
            let reencoded = serde_json::to_string(&decoded).expect("re-encode");
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&reencoded).unwrap(),
                serde_json::from_str::<serde_json::Value>(line).unwrap(),
                "outbound golden {frame_type} must round-trip unchanged"
            );
            outbound += 1;
            continue;
        }
        let decoded = decode(line)
            .unwrap_or_else(|error| panic!("inbound golden {frame_type} must decode: {error}"));
        let reencoded = serde_json::to_string(&decoded).expect("re-encode");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&reencoded).unwrap(),
            serde_json::from_str::<serde_json::Value>(line).unwrap(),
            "inbound golden {frame_type} must round-trip unchanged"
        );
        inbound += 1;
    }
    assert!(
        inbound > 0 && outbound > 0,
        "the golden must cover both directions"
    );
}

#[test]
fn the_protocol_version_matches_the_generated_schema_hash() {
    let schema: serde_json::Value = serde_json::from_slice(
        &std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../../../packages/core/src/harness-host/protocol.schema.json"
        ))
        .expect("read harness schema"),
    )
    .expect("parse harness schema");
    assert_eq!(
        schema["x-protocol-version"].as_u64().expect("version"),
        u64::from(HARNESS_PROTOCOL_VERSION)
    );
}

#[test]
fn discriminant_sets_match_the_generated_schema() {
    let schema_path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../../packages/core/src/harness-host/protocol.schema.json"
    );
    let schema: serde_json::Value =
        serde_json::from_slice(&std::fs::read(schema_path).expect("read harness schema"))
            .expect("parse harness schema");
    let definitions = &schema["definitions"];
    let union_members = |name: &str| -> Vec<String> {
        definitions[name]["anyOf"]
            .as_array()
            .unwrap_or_else(|| panic!("{name} must be an anyOf union"))
            .iter()
            .map(|member| {
                member["$ref"]
                    .as_str()
                    .expect("union member must be a $ref")
                    .rsplit('/')
                    .next()
                    .unwrap()
                    .to_string()
            })
            .collect()
    };
    let constant_of = |definition: &str, field: &str| -> String {
        definitions[definition]["properties"][field]["const"]
            .as_str()
            .unwrap_or_else(|| panic!("{definition}.{field} must be a const discriminant"))
            .to_string()
    };

    let mut schema_frames: Vec<String> = union_members("HarnessHostToHost")
        .iter()
        .map(|member| constant_of(member, "t"))
        .collect();
    let mut expected_frames: Vec<String> = INBOUND_FRAMES
        .iter()
        .map(|value| value.to_string())
        .collect();
    schema_frames.sort();
    expected_frames.sort();
    assert_eq!(schema_frames, expected_frames);

    let mut schema_kinds: Vec<String> = union_members("HarnessEvent")
        .iter()
        .map(|member| constant_of(member, "kind"))
        .collect();
    let mut expected_kinds: Vec<String> =
        EVENT_KINDS.iter().map(|value| value.to_string()).collect();
    schema_kinds.sort();
    expected_kinds.sort();
    assert_eq!(schema_kinds, expected_kinds);

    let mut schema_ops: Vec<String> = union_members("HarnessResponse")
        .iter()
        .map(|member| constant_of(member, "op"))
        .collect();
    let mut expected_ops: Vec<String> =
        RESPONSE_OPS.iter().map(|value| value.to_string()).collect();
    schema_ops.sort();
    expected_ops.sort();
    assert_eq!(schema_ops, expected_ops);
}
