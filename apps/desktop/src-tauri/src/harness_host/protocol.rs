//! Thin runtime helpers around the schema-generated Harness Host bindings.
//!
//! Feature: `planning/features/2026-07-30-harness-host.md` (T2).
//!
//! Every message type comes from `packages/core/src/harness-host/protocol.ts` via
//! `protocol.schema.json` and `build.rs`. Nothing in this file re-declares a wire
//! shape. What it does add is the small amount of judgement the generated types
//! cannot express:
//!
//! - constructors so discriminant literals stay out of bridge call sites,
//! - a *strict* decoder, because the generated enums are `untagged` and would
//!   otherwise coerce an unknown `t` into whichever variant happens to fit,
//! - the per-scope sequence validator, which is the reason a replayed or
//!   out-of-order event can never reach the renderer,
//! - a classification of which frames may jump the queue during shutdown.

#![allow(
    clippy::clone_on_copy,
    clippy::enum_variant_names,
    clippy::large_enum_variant
)]

include!(concat!(env!("OUT_DIR"), "/harness_protocol.generated.rs"));
include!("protocol_version.generated.rs");

use std::collections::HashMap;

/// Frame discriminants this build understands, in wire order.
///
/// The generated enums are `#[serde(untagged)]` because the schema expresses the
/// union as `anyOf`, and the generated `t` field is a plain `String`. Serde would
/// therefore accept `{"t":"telepathy","v":1}` as a hello frame. Decoding through
/// [`decode`] instead makes an unrecognised discriminant a rejection, which is
/// what the reliability contract requires of the boundary.
///
/// `discriminant_sets_match_the_generated_schema` proves these lists stay equal
/// to the schema the types were generated from.
const INBOUND_FRAMES: &[&str] = &["ready", "fatal", "response", "event", "content_request"];
const EVENT_KINDS: &[&str] = &[
    "message_delta",
    "message_completed",
    "item_upsert",
    "activity",
    "approval_request",
    "question",
    "usage",
    "error",
    "phase_changed",
    "turn",
    "commands_changed",
    "models_changed",
    "inventory_changed",
];
const RESPONSE_OPS: &[&str] = &[
    "inventory.refresh",
    "models.list",
    "session.ready",
    "acknowledged",
    "configuration.probe",
];

/// Why an inbound line was not accepted as a frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrameError {
    /// Not JSON, or not a JSON object.
    Malformed(String),
    /// Missing or non-string `t`.
    MissingDiscriminant,
    /// A `t`, `kind`, or `op` this build does not know. Usually version skew.
    UnknownDiscriminant { field: &'static str, value: String },
    /// Known discriminant, wrong shape.
    Invalid { frame: String, reason: String },
    /// Over the per-frame byte budget, so it is dropped before parsing.
    TooLarge { bytes: usize, limit: usize },
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Malformed(reason) => write!(formatter, "malformed frame: {reason}"),
            Self::MissingDiscriminant => write!(formatter, "frame has no 't' discriminant"),
            Self::UnknownDiscriminant { field, value } => {
                write!(formatter, "unknown {field}: {value}")
            }
            Self::Invalid { frame, reason } => write!(formatter, "invalid {frame} frame: {reason}"),
            Self::TooLarge { bytes, limit } => {
                write!(
                    formatter,
                    "frame is {bytes} bytes, over the {limit} byte limit"
                )
            }
        }
    }
}

/// Largest single inbound frame. A harness that streams a whole file into one
/// event must be refused at the seam, not after it has allocated.
pub const MAX_FRAME_BYTES: usize = 512 * 1024;

/// Decode one NDJSON line from the Harness Host, rejecting anything this build
/// does not recognise.
pub fn decode(line: &str) -> Result<HarnessHostToHost, FrameError> {
    if line.len() > MAX_FRAME_BYTES {
        return Err(FrameError::TooLarge {
            bytes: line.len(),
            limit: MAX_FRAME_BYTES,
        });
    }
    let value: serde_json::Value =
        serde_json::from_str(line).map_err(|error| FrameError::Malformed(error.to_string()))?;
    let object = value
        .as_object()
        .ok_or_else(|| FrameError::Malformed("frame is not a JSON object".into()))?;

    let frame_type: &str = object
        .get("t")
        .and_then(serde_json::Value::as_str)
        .ok_or(FrameError::MissingDiscriminant)?;
    if !INBOUND_FRAMES.contains(&frame_type) {
        return Err(FrameError::UnknownDiscriminant {
            field: "frame type",
            value: frame_type.to_string(),
        });
    }

    // Nested unions have the same weakness as the outer one, so their
    // discriminants are checked before the structural decode.
    if frame_type == "event" {
        let kind = object
            .get("envelope")
            .and_then(|envelope| envelope.get("event"))
            .and_then(|event| event.get("kind"))
            .and_then(serde_json::Value::as_str)
            .ok_or(FrameError::Invalid {
                frame: "event".into(),
                reason: "envelope.event.kind is missing".into(),
            })?;
        if !EVENT_KINDS.contains(&kind) {
            return Err(FrameError::UnknownDiscriminant {
                field: "event kind",
                value: kind.to_string(),
            });
        }
    }
    if frame_type == "response" {
        if let Some(op) = object
            .get("payload")
            .and_then(|payload| payload.get("op"))
            .and_then(serde_json::Value::as_str)
        {
            if !RESPONSE_OPS.contains(&op) {
                return Err(FrameError::UnknownDiscriminant {
                    field: "response op",
                    value: op.to_string(),
                });
            }
        }
    }

    let frame_type = frame_type.to_string();
    serde_json::from_value(value).map_err(|error| FrameError::Invalid {
        frame: frame_type,
        reason: error.to_string(),
    })
}

/// The scope an event's `sequence` counts within.
///
/// Session events are ordered per session; inventory and other host-level events
/// share one host scope. Mixing them into a single counter would make a session's
/// ordering depend on unrelated host chatter.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum EventScope {
    Session(String),
    Host,
}

impl EventScope {
    pub fn of(envelope: &HarnessEventEnvelope) -> Self {
        match &envelope.session_id {
            Some(session_id) => Self::Session(session_id.clone()),
            None => Self::Host,
        }
    }
}

/// Why an inbound envelope was refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SequenceRejection {
    /// Already seen. A resumed adapter may legitimately re-emit; the ledger
    /// deduplicates on `eventId`, and the renderer must not see it twice.
    Replay { expected: i64, received: i64 },
    /// A hole. Something was lost, so the stream is no longer trustworthy and the
    /// scope must resynchronise rather than render a gap.
    Gap { expected: i64, received: i64 },
    /// Sequences start at 1. Zero or negative means a malformed producer.
    NotPositive { received: i64 },
}

impl std::fmt::Display for SequenceRejection {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Replay { expected, received } => {
                write!(
                    formatter,
                    "replayed sequence {received}, expected {expected}"
                )
            }
            Self::Gap { expected, received } => {
                write!(
                    formatter,
                    "sequence gap: got {received}, expected {expected}"
                )
            }
            Self::NotPositive { received } => {
                write!(formatter, "sequence {received} is not positive")
            }
        }
    }
}

/// Enforces "monotonic, gapless, per scope" for inbound events.
///
/// This is deliberately strict. A silently dropped event would leave the UI and
/// the ledger describing different histories, which is far worse than a visible
/// resynchronisation.
#[derive(Debug, Default)]
pub struct SequenceGuard {
    last_seen: HashMap<EventScope, i64>,
}

impl SequenceGuard {
    pub fn new() -> Self {
        Self::default()
    }

    /// Accept `envelope` if it is the next event for its scope.
    pub fn accept(&mut self, envelope: &HarnessEventEnvelope) -> Result<(), SequenceRejection> {
        let received = envelope.sequence;
        if received < 1 {
            return Err(SequenceRejection::NotPositive { received });
        }
        let scope = EventScope::of(envelope);
        let expected = self.last_seen.get(&scope).copied().unwrap_or(0) + 1;
        if received < expected {
            return Err(SequenceRejection::Replay { expected, received });
        }
        if received > expected {
            return Err(SequenceRejection::Gap { expected, received });
        }
        self.last_seen.insert(scope, received);
        Ok(())
    }

    /// Forget a closed session so its counter cannot leak into a later session
    /// that reuses the id, and so a long-lived host does not grow without bound.
    pub fn forget_session(&mut self, session_id: &str) {
        self.last_seen
            .remove(&EventScope::Session(session_id.to_string()));
    }

    /// Restart a scope after a rejected gap. The rejected frame becomes the
    /// baseline, so the next contiguous frame is accepted while the renderer
    /// reloads the authoritative SQLite snapshot.
    pub fn resynchronise(&mut self, scope: &EventScope, last_received: i64) {
        self.last_seen.insert(scope.clone(), last_received);
    }
}

/// Frames the host sends. Constructors keep discriminant literals in one place.
pub mod host {
    use super::*;

    pub fn hello() -> HostToHarnessHost {
        HostToHarnessHost::HelloMsg(HarnessHelloMsg {
            t: "hello".into(),
            v: i64::from(HARNESS_PROTOCOL_VERSION),
        })
    }

    pub fn shutdown() -> HostToHarnessHost {
        HostToHarnessHost::ShutdownMsg(HarnessShutdownMsg {
            t: "shutdown".into(),
        })
    }

    pub fn request(id: impl Into<String>, payload: HarnessRequest) -> HostToHarnessHost {
        HostToHarnessHost::RequestMsg(HarnessRequestMsg {
            t: "request".into(),
            id: id.into(),
            payload,
        })
    }

    pub fn content_response(
        id: impl Into<String>,
        result: Result<HarnessContentResponse, HarnessFailure>,
    ) -> HostToHarnessHost {
        let (ok, payload, error) = match result {
            Ok(payload) => (true, Some(payload), None),
            Err(error) => (false, None, Some(error)),
        };
        HostToHarnessHost::ContentResponseMsg(HarnessContentResponseMsg {
            t: "content_response".into(),
            id: id.into(),
            ok,
            payload,
            error,
        })
    }
}

/// Whether a frame must be written ahead of queued traffic.
///
/// Shutdown, interrupt, and an approval answer are all cases where waiting behind
/// a backlog is the failure: the user is either quitting, cancelling, or being
/// blocked on. Everything else takes its turn.
pub fn is_priority(frame: &HostToHarnessHost) -> bool {
    match frame {
        HostToHarnessHost::ShutdownMsg(_) => true,
        HostToHarnessHost::RequestMsg(message) => matches!(
            message.payload,
            HarnessRequest::SessionInterruptRequest(_)
                | HarnessRequest::SessionRespondRequest(_)
                | HarnessRequest::SessionCloseRequest(_)
        ),
        HostToHarnessHost::ContentResponseMsg(_) => true,
        HostToHarnessHost::HelloMsg(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn envelope(session: Option<&str>, sequence: i64) -> HarnessEventEnvelope {
        HarnessEventEnvelope {
            binding_generation: session.map(|_| 1),
            event_id: format!("event-{sequence}"),
            session_id: session.map(str::to_string),
            exec_turn_id: None,
            sequence,
            at: 1_700_000_000_000,
            event: HarnessEvent::PhaseChangedEvent(PhaseChangedEvent {
                kind: "phase_changed".into(),
                phase: SessionPhase::Working,
            }),
        }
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

    /// A resumed adapter re-emitting an event must not reach the renderer twice.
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

    /// Two sessions must not share a counter, or one session's traffic would make
    /// the other look out of order.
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

    /// A closed session's id may be reused by a later conversation. A stale
    /// counter would reject that new session's very first event.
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

    /// The seam is only safe if both sides agree byte for byte. Round-tripping
    /// through the wire format proves the generated Rust matches the schema the
    /// TypeScript side was generated from.
    #[test]
    fn every_frame_round_trips_through_the_wire_format() {
        let frames = vec![
            host::hello(),
            host::shutdown(),
            host::request(
                "req-1",
                HarnessRequest::SessionCreateRequest(SessionCreateRequest {
                    op: "session.create".into(),
                    session_id: "conversation-1".into(),
                    thread_id: "thread-1".into(),
                    harness_id: HarnessId("codex".into()),
                    worktree_path: "/Users/example/exec/worktrees/repo/wt-1".into(),
                    model_id: Some("gpt-5-codex".into()),
                    plan_policy: None,
                    transcript_protocol: None,
                }),
            ),
        ];

        for frame in frames {
            let line = serde_json::to_string(&frame).expect("encode frame");
            assert!(!line.contains('\n'), "NDJSON frames must be one line");
            let decoded: HostToHarnessHost = serde_json::from_str(&line).expect("decode frame");
            assert_eq!(
                serde_json::to_string(&decoded).unwrap(),
                line,
                "a frame must survive a round trip unchanged"
            );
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
        let decoded = decode(&ready_line()).expect("a ready frame must decode");

        assert!(matches!(decoded, HarnessHostToHost::ReadyMsg(_)));
        assert!(matches!(
            decode(&event_line("phase_changed")).unwrap(),
            HarnessHostToHost::EventMsg(_)
        ));
    }

    /// The generated enums are `untagged`, so without a strict decoder serde
    /// happily reads `{"t":"telepathy","v":1}` as a hello frame. A boundary that
    /// coerces an unknown discriminant into a known variant is how version skew
    /// turns into corrupt history.
    #[test]
    fn an_unknown_frame_type_is_rejected_rather_than_coerced() {
        let unknown = r#"{"t":"telepathy","v":1,"hostVersion":"x","packs":[]}"#;

        assert!(
            serde_json::from_str::<HarnessHostToHost>(unknown).is_ok(),
            "sanity: untagged serde is exactly what makes the strict decoder necessary"
        );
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

    /// A harness that streams a whole file into one event must be refused before
    /// the host allocates for it.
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

    /// The same golden fixture the TypeScript contract test uses.
    ///
    /// Two independent decoders checked against one byte stream is the only way to
    /// know the seam actually agrees. A fixture only one side reads proves nothing
    /// about interoperability.
    #[test]
    fn every_golden_inbound_frame_decodes_in_rust_too() {
        let fixture = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../packages/core/test/golden/harness-protocol.ndjson"
        ))
        .expect("read the shared harness protocol golden");

        let mut inbound = 0;
        let mut outbound = 0;
        for line in fixture.lines().filter(|line| !line.trim().is_empty()) {
            let frame_type = serde_json::from_str::<serde_json::Value>(line).expect("golden JSON")
                ["t"]
                .as_str()
                .expect("golden frame has a discriminant")
                .to_string();
            if matches!(
                frame_type.as_str(),
                "hello" | "shutdown" | "request" | "content_response"
            ) {
                // The other direction: constructed here, decoded by TypeScript.
                let decoded: HostToHarnessHost =
                    serde_json::from_str(line).unwrap_or_else(|error| {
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

    /// The version on the wire is derived from the schema hash. If the two ever
    /// disagree, a stale build would silently talk an older dialect.
    #[test]
    fn the_protocol_version_matches_the_generated_schema_hash() {
        let schema: serde_json::Value = serde_json::from_slice(
            &std::fs::read(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../packages/core/src/harness-host/protocol.schema.json"
            ))
            .expect("read harness schema"),
        )
        .expect("parse harness schema");

        assert_eq!(
            schema["x-protocol-version"].as_u64().expect("version"),
            u64::from(HARNESS_PROTOCOL_VERSION)
        );
    }

    /// The strict decoder's discriminant lists are a hand-maintained mirror of the
    /// schema. This test is what keeps "hand-maintained" from meaning "drifts".
    #[test]
    fn discriminant_sets_match_the_generated_schema() {
        let schema_path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../packages/core/src/harness-host/protocol.schema.json"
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
        assert_eq!(
            schema_frames, expected_frames,
            "INBOUND_FRAMES has drifted from the schema"
        );

        let mut schema_kinds: Vec<String> = union_members("HarnessEvent")
            .iter()
            .map(|member| constant_of(member, "kind"))
            .collect();
        let mut expected_kinds: Vec<String> =
            EVENT_KINDS.iter().map(|value| value.to_string()).collect();
        schema_kinds.sort();
        expected_kinds.sort();
        assert_eq!(
            schema_kinds, expected_kinds,
            "EVENT_KINDS has drifted from the schema"
        );

        let mut schema_ops: Vec<String> = union_members("HarnessResponse")
            .iter()
            .map(|member| constant_of(member, "op"))
            .collect();
        let mut expected_ops: Vec<String> =
            RESPONSE_OPS.iter().map(|value| value.to_string()).collect();
        schema_ops.sort();
        expected_ops.sort();
        assert_eq!(
            schema_ops, expected_ops,
            "RESPONSE_OPS has drifted from the schema"
        );
    }
}
