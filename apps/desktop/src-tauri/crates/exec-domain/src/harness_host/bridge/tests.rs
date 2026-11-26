use super::discovery::is_exec_core;
use super::transport::harness_host_diagnostic;
use super::types::NORMAL_QUEUE_CAPACITY;
use super::*;

#[path = "epoch_recovery_tests.rs"]
mod epoch_recovery_tests;

#[path = "content_epoch_tests.rs"]
mod content_epoch_tests;

#[path = "stop_witness_tests.rs"]
mod stop_witness_tests;

#[test]
fn ordinary_host_diagnostics_are_classified_without_raw_text() {
    let code = harness_host_diagnostic("[harness-host] loaded 3 pack(s) for /Users/alice/secret");
    assert_eq!(code, "child_stderr");
    assert!(!code.contains("alice") && !code.contains("secret"));
}
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Condvar;

type EpochFailure = (Vec<(String, String)>, &'static str);

/// What the observer was told to durably record about one quarantine.
#[derive(Debug, Clone)]
struct QuarantineRecord {
    session_id: String,
    exec_turn_id: Option<String>,
    category: &'static str,
    event_id: Option<String>,
    detail: Option<String>,
}

#[derive(Default)]
struct RecordingObserver {
    events: Mutex<Vec<HarnessEventEnvelope>>,
    rejections: Mutex<Vec<String>>,
    quarantines: Mutex<Vec<QuarantineRecord>>,
    failed_turns: Mutex<Vec<QuarantineRecord>>,
    disconnects: AtomicUsize,
    block_disconnect: AtomicBool,
    disconnect_release: (Mutex<bool>, Condvar),
    next_failure: Mutex<Option<ObserveError>>,
    epoch_failures: Mutex<Vec<EpochFailure>>,
    content_requests: AtomicUsize,
    block_content: AtomicBool,
    content_release: (Mutex<bool>, Condvar),
    reconcile_attempts: Mutex<Vec<(String, String)>>,
    reconcile_results: Mutex<Vec<(String, String, bool)>>,
    allow_reconcile: AtomicBool,
}

impl EventObserver for RecordingObserver {
    fn observe(&self, envelope: HarnessEventEnvelope) -> Result<(), ObserveError> {
        if let Some(failure) = self.next_failure.lock().unwrap().take() {
            return Err(failure);
        }
        self.events.lock().unwrap().push(envelope);
        Ok(())
    }
    fn reject(&self, reason: String) {
        self.rejections.lock().unwrap().push(reason);
    }
    fn quarantine(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        diagnostic: crate::store::ledger::QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        self.quarantines.lock().unwrap().push(QuarantineRecord {
            session_id: session_id.to_owned(),
            exec_turn_id: exec_turn_id.map(str::to_owned),
            category: diagnostic.category,
            event_id: diagnostic.event_id.map(str::to_owned),
            detail: diagnostic.detail.map(str::to_owned),
        });
        Ok(())
    }
    fn fail_turn(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        diagnostic: crate::store::ledger::QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        self.failed_turns.lock().unwrap().push(QuarantineRecord {
            session_id: session_id.to_owned(),
            exec_turn_id: exec_turn_id.map(str::to_owned),
            category: diagnostic.category,
            event_id: diagnostic.event_id.map(str::to_owned),
            detail: diagnostic.detail.map(str::to_owned),
        });
        Ok(())
    }
    fn begin_reconcile_turn(
        &self,
        session_id: &str,
        exec_turn_id: &str,
    ) -> Result<bool, ObserveError> {
        self.reconcile_attempts
            .lock()
            .unwrap()
            .push((session_id.to_owned(), exec_turn_id.to_owned()));
        Ok(self.allow_reconcile.load(Ordering::SeqCst))
    }
    fn finish_reconcile_turn(
        &self,
        session_id: &str,
        exec_turn_id: &str,
        succeeded: bool,
        diagnostic: crate::store::ledger::QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        self.reconcile_results.lock().unwrap().push((
            session_id.to_owned(),
            exec_turn_id.to_owned(),
            succeeded,
        ));
        if !succeeded {
            self.failed_turns.lock().unwrap().push(QuarantineRecord {
                session_id: session_id.to_owned(),
                exec_turn_id: Some(exec_turn_id.to_owned()),
                category: diagnostic.category,
                event_id: diagnostic.event_id.map(str::to_owned),
                detail: diagnostic.detail.map(str::to_owned),
            });
        }
        Ok(())
    }
    fn disconnected(&self) {
        self.disconnects.fetch_add(1, Ordering::SeqCst);
        if self.block_disconnect.load(Ordering::SeqCst) {
            let (released, signal) = &self.disconnect_release;
            let mut released = released.lock().unwrap();
            while !*released {
                released = signal.wait(released).unwrap();
            }
        }
    }
    fn epoch_failed(&self, active_turns: Vec<(String, String)>, category: &'static str) {
        self.epoch_failures
            .lock()
            .unwrap()
            .push((active_turns, category));
    }
    fn content_request(
        &self,
        _request: protocol::HarnessContentRequest,
    ) -> Result<protocol::HarnessContentResponse, HarnessFailure> {
        self.content_requests.fetch_add(1, Ordering::SeqCst);
        if self.block_content.load(Ordering::SeqCst) {
            let (released, signal) = &self.content_release;
            let mut released = released.lock().unwrap();
            while !*released {
                released = signal.wait(released).unwrap();
            }
        }
        Err(HarnessFailure {
            code: protocol::HarnessFailureCode::UnsupportedCapability,
            message: "Local output is unavailable in this test.".into(),
            retryable: false,
        })
    }
}

struct Sink;
impl Write for Sink {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// A `Shared` with no child, so the inbound path is testable on its own.
fn shared_with(observer: Arc<RecordingObserver>) -> Arc<Shared> {
    let writer = HostWriter::spawn(Sink, WRITER_LIMITS);
    shared_with_writer(observer, writer)
}

fn shared_with_writer(observer: Arc<RecordingObserver>, writer: Arc<HostWriter>) -> Arc<Shared> {
    let content_worker = ContentWorker::spawn(observer.clone(), writer.clone());
    let shared = Arc::new(Shared {
        writer,
        pending: Mutex::new(HashMap::new()),
        sequences: Mutex::new(SequenceGuard::new()),
        counters: Mutex::new(BridgeCounters::default()),
        observer,
        child: Mutex::new(None),
        _tracked: Mutex::new(None),
        ready: OnceLock::new(),
        shutting_down: Mutex::new(false),
        terminal: AtomicBool::new(false),
        reader_finished: (Mutex::new(true), Condvar::new()),
        stop: StopWitness::new(),
        next_request_id: Mutex::new(0),
        quarantined_sessions: Mutex::new(HashSet::new()),
        active_turns: Mutex::new(HashMap::new()),
        binding_generations: Mutex::new(HashMap::new()),
        durable_ready: Mutex::new(HashMap::new()),
        content_worker,
        self_ref: OnceLock::new(),
    });
    let _ = shared.self_ref.set(Arc::downgrade(&shared));
    shared
}

/// A bridge that reports `session_id` as attached to a running host process, for tests of the
/// code that decides what to do about a chat that is, or is not, already attached.
pub(crate) fn bridge_with_attached_session(session_id: &str) -> Arc<HarnessHostBridge> {
    let shared = shared_with(Arc::new(RecordingObserver::default()));
    shared.observe_binding_generation(session_id, 1);
    Arc::new(HarnessHostBridge { shared })
}

#[tokio::test]
async fn a_rejected_enqueue_does_not_consume_a_request_id() {
    let writer = Arc::new(HostWriter::detached(WRITER_LIMITS));
    for _ in 0..NORMAL_QUEUE_CAPACITY {
        assert_eq!(
            writer.normal(OutboundFrame {
                line: "{}\n".into(),
                label: "test.normal",
            }),
            WriteAcceptance::Accepted
        );
    }
    let shared = shared_with_writer(Arc::new(RecordingObserver::default()), writer);
    let bridge = HarnessHostBridge {
        shared: shared.clone(),
    };

    let rejected = bridge
        .request(HarnessRequest::InventoryRefreshRequest(
            protocol::InventoryRefreshRequest {
                op: "inventory.refresh".into(),
                harness_id: None,
            },
        ))
        .await;

    assert!(matches!(rejected, Err(RequestError::Rejected)));
    assert_eq!(*shared.next_request_id.lock().unwrap(), 0);
    assert!(shared.pending.lock().unwrap().is_empty());

    let accepted = tokio::spawn(async move {
        bridge
            .request(HarnessRequest::SessionInterruptRequest(
                protocol::SessionInterruptRequest {
                    op: "session.interrupt".into(),
                    session_id: "conversation-1".into(),
                },
            ))
            .await
    });
    for _ in 0..100 {
        if shared.pending.lock().unwrap().contains_key("r1") {
            break;
        }
        tokio::task::yield_now().await;
    }
    assert!(
        shared.pending.lock().unwrap().contains_key("r1"),
        "the next accepted frame must reuse the unseen id"
    );
    accepted.abort();
    shared.pending.lock().unwrap().clear();
}

#[test]
fn a_late_successful_session_ready_is_closed_instead_of_bound() {
    let shared = shared_with(Arc::new(RecordingObserver::default()));
    let line = r#"{"t":"response","id":"r1","ok":true,"payload":{"op":"session.ready","reused":false,"binding":{"sessionId":"conversation-1","threadId":"thread-1","harnessId":"codex","nativeSessionId":"thread_abc","modelId":"gpt-5-codex","worktreePath":"/tmp/wt-1","adapterVersion":"codex-app-server/1.0.0","bindingGeneration":1,"phase":"ready"},"capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic","executableCommands":true,"approvals":"native_interactive","persistentSessions":true,"interrupt":true,"questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},"models":[],"commands":[]}}"#;

    assert!(feed(&shared, line));

    assert_eq!(
        *shared.next_request_id.lock().unwrap(),
        2,
        "late session.ready must enqueue interrupt and close"
    );
    assert!(
        !shared
            .binding_generations
            .lock()
            .unwrap()
            .contains_key("conversation-1"),
        "an abandoned caller must not establish a live binding"
    );
    assert_eq!(shared.counters.lock().unwrap().responses_unmatched, 1);
}

fn event_line(session: Option<&str>, sequence: i64) -> String {
    let session_json = match session {
        Some(id) => format!("\"{id}\""),
        None => "null".into(),
    };
    let generation_json = session.map_or_else(String::new, |_| ",\"bindingGeneration\":1".into());
    format!(
        r#"{{"t":"event","envelope":{{"eventId":"e{sequence}","sessionId":{session_json}{generation_json},"sequence":{sequence},"at":1,"event":{{"kind":"phase_changed","phase":"working"}}}}}}"#
    )
}

fn turn_owned_event_line(session: &str, turn: &str, sequence: i64) -> String {
    turn_owned_generation_event_line(session, turn, 1, sequence)
}

fn content_open_message(generation: i64, turn: &str) -> protocol::HarnessContentRequestMsg {
    protocol::HarnessContentRequestMsg {
        t: "content_request".into(),
        id: uuid::Uuid::new_v4().to_string(),
        payload: protocol::HarnessContentRequest::OpenRequest(protocol::ContentOpenRequest {
            op: "content.open".into(),
            session_id: "conversation-1".into(),
            binding_generation: generation,
            exec_turn_id: turn.into(),
            owner_canonical_key: "tool:1".into(),
            artifact_stream_key: "stdout:1".into(),
            block_key: "stdout".into(),
            ordinal: 0,
            content_model_version: 1,
            semantic_type: "tool_output".into(),
            label: Some("Command output".into()),
            revision: 1,
            media_type: "text/plain".into(),
            relation: Some("tool_output".into()),
            maximum_bytes: 1024,
        }),
    }
}

#[test]
fn content_requests_require_the_live_generation_and_turn_and_reject_quarantine() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    shared
        .binding_generations
        .lock()
        .unwrap()
        .insert("conversation-1".into(), 7);
    shared
        .active_turns
        .lock()
        .unwrap()
        .insert("conversation-1".into(), "turn-1".into());

    assert!(shared.dispatch_content(content_open_message(6, "turn-1")));
    assert!(shared.dispatch_content(content_open_message(7, "turn-old")));
    assert_eq!(observer.content_requests.load(Ordering::SeqCst), 0);

    shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .insert("conversation-1".into());
    assert!(shared.dispatch_content(content_open_message(7, "turn-1")));
    assert_eq!(observer.content_requests.load(Ordering::SeqCst), 0);

    shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .remove("conversation-1");
    assert!(shared.dispatch_content(content_open_message(7, "turn-1")));
    for _ in 0..100 {
        if observer.content_requests.load(Ordering::SeqCst) == 1 {
            break;
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(observer.content_requests.load(Ordering::SeqCst), 1);
}

#[test]
fn current_sessions_belong_only_to_this_host_epoch_and_exclude_quarantine() {
    let shared = shared_with(Arc::new(RecordingObserver::default()));
    shared.observe_binding_generation("session-b", 1);
    shared.observe_binding_generation("session-a", 2);
    shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .insert("session-b".into());

    assert_eq!(shared.current_session_ids(), vec!["session-a"]);

    shared.binding_generations.lock().unwrap().clear();
    assert!(
        shared.current_session_ids().is_empty(),
        "a replacement Host epoch inherits no session identity"
    );
}

#[tokio::test]
async fn outbound_turn_request_authorizes_content_before_the_first_event() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("conversation-1", 7);
    let bridge = HarnessHostBridge {
        shared: shared.clone(),
    };
    let request = tokio::spawn(async move {
        bridge
            .request(HarnessRequest::SessionSendRequest(
                protocol::SessionSendRequest {
                    exec_turn_id: "turn-1".into(),
                    op: "session.send".into(),
                    session_id: "conversation-1".into(),
                    text: "start".into(),
                    effort: None,
                },
            ))
            .await
    });
    for _ in 0..100 {
        if !shared.pending.lock().unwrap().is_empty() {
            break;
        }
        tokio::task::yield_now().await;
    }

    assert_eq!(
        shared
            .active_turns
            .lock()
            .unwrap()
            .get("conversation-1")
            .map(String::as_str),
        Some("turn-1")
    );
    assert!(shared.dispatch_content(content_open_message(7, "turn-1")));
    for _ in 0..100 {
        if observer.content_requests.load(Ordering::SeqCst) == 1 {
            break;
        }
        tokio::task::yield_now().await;
    }
    assert_eq!(observer.content_requests.load(Ordering::SeqCst), 1);

    request.abort();
    shared.pending.lock().unwrap().clear();
}

#[test]
fn artifact_finalization_has_two_workers_and_four_queued_jobs() {
    let observer = Arc::new(RecordingObserver::default());
    observer.block_content.store(true, Ordering::SeqCst);
    let shared = shared_with(observer.clone());
    shared
        .binding_generations
        .lock()
        .unwrap()
        .insert("conversation-1".into(), 7);
    shared
        .active_turns
        .lock()
        .unwrap()
        .insert("conversation-1".into(), "turn-1".into());

    assert!(shared.dispatch_content(content_open_message(7, "turn-1")));
    assert!(shared.dispatch_content(content_open_message(7, "turn-1")));
    for _ in 0..100 {
        if observer.content_requests.load(Ordering::SeqCst) == 2 {
            break;
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(observer.content_requests.load(Ordering::SeqCst), 2);

    for _ in 0..5 {
        assert!(shared.dispatch_content(content_open_message(7, "turn-1")));
    }
    let (released, signal) = &observer.content_release;
    *released.lock().unwrap() = true;
    signal.notify_all();
    for _ in 0..100 {
        if observer.content_requests.load(Ordering::SeqCst) == 6 {
            break;
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(
        observer.content_requests.load(Ordering::SeqCst),
        6,
        "the seventh job must receive a busy response instead of growing the queue",
    );
}

fn turn_owned_generation_event_line(
    session: &str,
    turn: &str,
    generation: i64,
    sequence: i64,
) -> String {
    format!(
        r#"{{"t":"event","envelope":{{"eventId":"e{generation}-{sequence}","sessionId":"{session}","bindingGeneration":{generation},"execTurnId":"{turn}","sequence":{sequence},"at":1,"event":{{"kind":"phase_changed","phase":"working"}}}}}}"#
    )
}

fn feed(shared: &Arc<Shared>, line: &str) -> bool {
    match protocol::decode(line) {
        Ok(frame) => shared.accept(frame),
        Err(error) => shared.handle_decode_fault(line, format!("{error}")),
    }
}

#[test]
fn a_well_ordered_event_stream_is_published_in_order() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("session-1", 1);

    for sequence in 1..=3 {
        feed(&shared, &event_line(Some("session-1"), sequence));
    }

    let sequences: Vec<i64> = observer
        .events
        .lock()
        .unwrap()
        .iter()
        .map(|envelope| envelope.sequence)
        .collect();
    assert_eq!(sequences, vec![1, 2, 3]);
    assert_eq!(shared.counters.lock().unwrap().events_accepted, 3);
}

#[test]
fn session_persistence_failure_quarantines_only_owner() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("session-bad", 1);
    shared.observe_binding_generation("session-good", 1);
    *observer.next_failure.lock().unwrap() = Some(ObserveError::SessionFault {
        session_id: "session-bad".into(),
        exec_turn_id: Some("turn-bad".into()),
        category: "event_persistence",
        event_id: Some("e1-1".into()),
        detail: Some("not_owned".into()),
        scope: crate::harness_host::runtime::SessionFaultScope::Fatal,
    });

    feed(
        &shared,
        &turn_owned_event_line("session-bad", "turn-bad", 1),
    );
    feed(
        &shared,
        &turn_owned_event_line("session-good", "turn-good", 1),
    );
    feed(
        &shared,
        &turn_owned_event_line("session-bad", "turn-bad", 2),
    );

    assert!(shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .contains("session-bad"));
    assert!(!shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .contains("session-good"));
    let sessions: Vec<_> = observer
        .events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|event| event.session_id.clone())
        .collect();
    assert_eq!(sessions, ["session-good"]);

    // The fault's own diagnostic is carried through to the durable recorder, so
    // a quarantine can name the exact event and reason that tripped it.
    let quarantines = observer.quarantines.lock().unwrap().clone();
    assert_eq!(quarantines.len(), 1);
    assert_eq!(quarantines[0].session_id, "session-bad");
    assert_eq!(quarantines[0].exec_turn_id.as_deref(), Some("turn-bad"));
    assert_eq!(quarantines[0].category, "event_persistence");
    assert_eq!(quarantines[0].event_id.as_deref(), Some("e1-1"));
    assert_eq!(quarantines[0].detail.as_deref(), Some("not_owned"));
}

#[test]
fn turn_local_persistence_fault_settles_turn_without_quarantining_session() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("session-bad", 1);
    shared.observe_binding_generation("session-good", 1);
    *observer.next_failure.lock().unwrap() = Some(ObserveError::SessionFault {
        session_id: "session-bad".into(),
        exec_turn_id: Some("turn-bad".into()),
        category: "event_persistence",
        event_id: Some("e1-1".into()),
        detail: Some("invalid_event:item upsert requires an exact turn".into()),
        scope: crate::harness_host::runtime::SessionFaultScope::RecoverableTurnLocal,
    });

    feed(
        &shared,
        &turn_owned_event_line("session-bad", "turn-bad", 1),
    );
    feed(
        &shared,
        &turn_owned_event_line("session-good", "turn-good", 1),
    );
    feed(
        &shared,
        &turn_owned_event_line("session-bad", "turn-bad-2", 2),
    );

    assert!(!shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .contains("session-bad"));
    assert!(!shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .contains("session-good"));

    let failed_turns = observer.failed_turns.lock().unwrap().clone();
    assert_eq!(failed_turns.len(), 1);
    assert_eq!(failed_turns[0].session_id, "session-bad");
    assert_eq!(failed_turns[0].exec_turn_id.as_deref(), Some("turn-bad"));
    assert_eq!(failed_turns[0].category, "event_persistence");
    assert_eq!(failed_turns[0].event_id.as_deref(), Some("e1-1"));
    assert_eq!(
        failed_turns[0].detail.as_deref(),
        Some("invalid_event:item upsert requires an exact turn"),
    );

    let quarantines = observer.quarantines.lock().unwrap().clone();
    assert!(quarantines.is_empty());
}

#[tokio::test]
async fn turn_local_fault_triggers_native_reconciliation_when_supported() {
    let observer = Arc::new(RecordingObserver::default());
    observer.allow_reconcile.store(true, Ordering::SeqCst);
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("session-reconcile", 1);
    *observer.next_failure.lock().unwrap() = Some(ObserveError::SessionFault {
        session_id: "session-reconcile".into(),
        exec_turn_id: Some("turn-reconcile".into()),
        category: "event_persistence",
        event_id: Some("e1-1".into()),
        detail: Some("invalid_event:item upsert requires an exact turn".into()),
        scope: crate::harness_host::runtime::SessionFaultScope::RecoverableTurnLocal,
    });

    feed(
        &shared,
        &turn_owned_event_line("session-reconcile", "turn-reconcile", 1),
    );

    let attempts = observer.reconcile_attempts.lock().unwrap().clone();
    assert_eq!(
        attempts,
        [("session-reconcile".into(), "turn-reconcile".into())]
    );
    assert!(observer.quarantines.lock().unwrap().is_empty());
    assert!(observer.failed_turns.lock().unwrap().is_empty());
}

#[test]
fn turn_local_too_large_fault_never_triggers_native_reconciliation() {
    let observer = Arc::new(RecordingObserver::default());
    observer.allow_reconcile.store(true, Ordering::SeqCst);
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("session-toolarge", 1);
    *observer.next_failure.lock().unwrap() = Some(ObserveError::SessionFault {
        session_id: "session-toolarge".into(),
        exec_turn_id: Some("turn-toolarge".into()),
        category: "event_persistence",
        event_id: Some("e1-1".into()),
        detail: Some("too_large:payload_json:16400".into()),
        scope: crate::harness_host::runtime::SessionFaultScope::PermanentTurnLocal,
    });

    feed(
        &shared,
        &turn_owned_event_line("session-toolarge", "turn-toolarge", 1),
    );

    let attempts = observer.reconcile_attempts.lock().unwrap().clone();
    assert!(
        attempts.is_empty(),
        "too_large must NEVER trigger native reconciliation"
    );
    let failed = observer.failed_turns.lock().unwrap().clone();
    assert_eq!(failed.len(), 1);
    assert_eq!(failed[0].session_id, "session-toolarge");
    assert_eq!(failed[0].exec_turn_id.as_deref(), Some("turn-toolarge"));
    assert_eq!(
        failed[0].detail.as_deref(),
        Some("too_large:payload_json:16400")
    );
    assert!(observer.quarantines.lock().unwrap().is_empty());
}

#[test]
fn shared_store_failure_stops_ingestion_and_marks_active_turns() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("session-active", 1);
    shared.observe_binding_generation("session-failing", 1);
    feed(
        &shared,
        &turn_owned_event_line("session-active", "turn-active", 1),
    );
    *observer.next_failure.lock().unwrap() = Some(ObserveError::StoreFault {
        category: "store_unavailable",
    });

    let frame = protocol::decode(&turn_owned_event_line("session-failing", "turn-failing", 1))
        .expect("event frame");
    assert!(
        !shared.accept(frame),
        "a shared-store failure stops the reader epoch"
    );
    assert_eq!(
        observer.epoch_failures.lock().unwrap().as_slice(),
        &[(
            (vec![("session-active".into(), "turn-active".into())]),
            "store_unavailable"
        )],
    );
}

#[tokio::test]
async fn quarantined_session_rejects_new_work_without_leaking_a_request() {
    let shared = shared_with(Arc::new(RecordingObserver::default()));
    shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .insert("session-bad".into());
    let bridge = HarnessHostBridge {
        shared: shared.clone(),
    };

    let result = bridge
        .request(HarnessRequest::SessionSendRequest(
            protocol::SessionSendRequest {
                exec_turn_id: "turn-new".into(),
                op: "session.send".into(),
                session_id: "session-bad".into(),
                text: "do not send".into(),
                effort: None,
            },
        ))
        .await;

    assert!(matches!(result, Err(RequestError::Quarantined)));
    assert!(shared.pending.lock().unwrap().is_empty());
}

#[test]
fn late_quarantined_generation_cannot_enter_reconnected_binding() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("session-1", 1);
    feed(
        &shared,
        &turn_owned_generation_event_line("session-1", "turn-old", 1, 1),
    );
    shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .insert("session-1".into());

    feed(
        &shared,
        &turn_owned_generation_event_line("session-1", "turn-new", 2, 1),
    );
    feed(
        &shared,
        &turn_owned_generation_event_line("session-1", "turn-old", 1, 2),
    );

    let generations: Vec<_> = observer
        .events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|event| event.binding_generation)
        .collect();
    assert_eq!(generations, [1]);
    assert!(
        shared
            .quarantined_sessions
            .lock()
            .unwrap()
            .contains("session-1"),
        "an inbound event cannot establish a fresh binding"
    );
}

/// The regression test for the failure this guard exists to prevent: a
/// replayed event rendering a second time after a resume.
#[test]
fn a_sequence_gap_quarantines_only_its_session() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("session-1", 1);

    feed(&shared, &event_line(Some("session-1"), 1));
    feed(&shared, &event_line(Some("session-1"), 3));
    feed(&shared, &event_line(Some("session-1"), 4));

    let sequences: Vec<i64> = observer
        .events
        .lock()
        .unwrap()
        .iter()
        .map(|event| event.sequence)
        .collect();
    assert_eq!(sequences, vec![1]);
    let counters = shared.counters.lock().unwrap().clone();
    assert_eq!(counters.events_accepted, 1);
    assert_eq!(counters.frames_rejected, 2);
    let rejections = observer.rejections.lock().unwrap().clone();
    assert!(
        rejections[0].contains("event_sequence_gap"),
        "{rejections:?}"
    );
    assert!(shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .contains("session-1"));

    // A sequence gap names the offending event and the counters that exposed
    // the hole, so a lost frame is diagnosable rather than a bare "gap".
    let quarantines = observer.quarantines.lock().unwrap().clone();
    assert_eq!(quarantines.len(), 1);
    assert_eq!(quarantines[0].category, "event_sequence_gap");
    assert_eq!(quarantines[0].event_id.as_deref(), Some("e3"));
    assert_eq!(
        quarantines[0].detail.as_deref(),
        Some("expected:2,received:3")
    );
}

/// One bad line must not cost the user every open conversation.
#[test]
fn an_attributable_bad_event_quarantines_only_its_session() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("session-bad", 1);
    shared.observe_binding_generation("session-good", 1);

    assert!(feed(
        &shared,
        r#"{"t":"event","envelope":{"eventId":"x","sessionId":"session-bad","bindingGeneration":1,"execTurnId":"turn-bad","sequence":1,"at":1,"event":{"kind":"telepathy"}}}"#,
    ));
    assert!(feed(&shared, &event_line(Some("session-good"), 1)));

    assert_eq!(
        observer.events.lock().unwrap().len(),
        1,
        "a valid event from another session must still arrive"
    );
    assert!(shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .contains("session-bad"));
}

#[test]
fn an_unattributable_bad_frame_fails_the_host_epoch() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());

    assert!(!feed(&shared, "not json at all"));
    assert_eq!(shared.counters.lock().unwrap().frames_rejected, 2);
    assert_eq!(
        observer.epoch_failures.lock().unwrap().as_slice(),
        &[(Vec::new(), "unattributable_frame")],
        "a framing fault must not be mislabeled as a storage outage"
    );
}

/// A handshake frame arriving mid-stream is a protocol fault, not a state
/// change that could silently re-declare the host's capabilities.
#[test]
fn a_second_handshake_frame_mid_stream_is_refused() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer.clone());

    feed(
        &shared,
        r#"{"t":"ready","v":1,"hostVersion":"x","packs":[]}"#,
    );

    assert_eq!(shared.counters.lock().unwrap().frames_rejected, 1);
    assert!(observer.rejections.lock().unwrap()[0].contains("handshake"));
}

#[test]
fn a_response_for_an_unknown_request_is_dropped_and_counted() {
    let observer = Arc::new(RecordingObserver::default());
    let shared = shared_with(observer);

    feed(
        &shared,
        r#"{"t":"response","id":"ghost","ok":true,"payload":{"op":"acknowledged"}}"#,
    );

    assert_eq!(shared.counters.lock().unwrap().responses_unmatched, 1);
}

#[tokio::test]
async fn a_response_settles_exactly_the_request_that_asked() {
    let shared = shared_with(Arc::new(RecordingObserver::default()));
    let (first_tx, first_rx) = oneshot::channel();
    let (second_tx, second_rx) = oneshot::channel();
    {
        let mut pending = shared.pending.lock().unwrap();
        pending.insert("r1".into(), first_tx);
        pending.insert("r2".into(), second_tx);
    }

    feed(
        &shared,
        r#"{"t":"response","id":"r2","ok":true,"payload":{"op":"acknowledged","sessionId":"s1"}}"#,
    );

    let second = second_rx.await.expect("r2 must be settled");
    assert!(second.is_ok());
    assert_eq!(
        shared.pending.lock().unwrap().len(),
        1,
        "settling one request must not disturb another"
    );
    drop(first_rx);
}

#[tokio::test]
async fn a_failure_response_carries_the_hosts_user_safe_message() {
    let shared = shared_with(Arc::new(RecordingObserver::default()));
    let (sender, receiver) = oneshot::channel();
    shared.pending.lock().unwrap().insert("r1".into(), sender);

    feed(
        &shared,
        r#"{"t":"response","id":"r1","ok":false,"error":{"code":"needs_sign_in","message":"Sign in to Codex to continue.","retryable":false}}"#,
    );

    let failure = receiver.await.unwrap().expect_err("must be a failure");
    assert_eq!(failure.message, "Sign in to Codex to continue.");
    assert_eq!(
        RequestError::Failed(failure).user_message(),
        "Sign in to Codex to continue."
    );
}

/// An `ok` response with no payload would otherwise resolve a caller with
/// nothing, which reads downstream as success with missing data.
#[tokio::test]
async fn an_ok_response_without_a_payload_is_treated_as_a_failure() {
    let shared = shared_with(Arc::new(RecordingObserver::default()));
    let (sender, receiver) = oneshot::channel();
    shared.pending.lock().unwrap().insert("r1".into(), sender);

    feed(&shared, r#"{"t":"response","id":"r1","ok":true}"#);

    assert!(receiver.await.unwrap().is_err());
}

/// When the host dies, every caller must be told, not left waiting for the
/// full request timeout.
#[tokio::test]
async fn a_disconnect_fails_every_pending_request_immediately() {
    let shared = shared_with(Arc::new(RecordingObserver::default()));
    let (sender, receiver) = oneshot::channel();
    shared.pending.lock().unwrap().insert("r1".into(), sender);

    shared.fail_all_pending(HarnessFailure {
        code: protocol::HarnessFailureCode::InternalError,
        message: "Exec lost its connection to the coding agent.".into(),
        retryable: true,
    });

    let failure = receiver.await.unwrap().expect_err("must fail");
    assert!(failure.retryable);
    assert!(shared.pending.lock().unwrap().is_empty());
}

#[test]
fn the_handshake_accepts_ready_and_ignores_noise_before_it() {
    // A blank line and a stray diagnostic before `ready` must not fail boot.
    let stream = format!(
        "\n{{\"t\":\"ready\",\"v\":{HARNESS_PROTOCOL_VERSION},\"hostVersion\":\"harness-host/0.1.0\",\"packs\":[\"codex\"]}}\n"
    );

    let ready = handshake(&mut stream.as_bytes(), Duration::from_secs(1)).expect("ready");

    assert_eq!(ready.protocol_version, HARNESS_PROTOCOL_VERSION);
    assert_eq!(ready.packs, vec!["codex".to_string()]);
}

#[test]
fn a_version_mismatch_fails_the_handshake_with_user_safe_copy() {
    let stream = format!(
        r#"{{"t":"ready","v":{},"hostVersion":"x","packs":[]}}"#,
        HARNESS_PROTOCOL_VERSION + 1
    );

    let error = handshake(&mut stream.as_bytes(), Duration::from_secs(1))
        .expect_err("a mismatch must not boot");

    assert!(error.contains("different versions"), "{error}");
    assert!(
        !error.contains("protocol"),
        "copy must stay user-facing: {error}"
    );
}

#[test]
fn a_host_that_dies_before_ready_fails_the_handshake() {
    let error =
        handshake(&mut "".as_bytes(), Duration::from_secs(1)).expect_err("EOF must not boot");

    assert!(error.contains("stopped before it was ready"), "{error}");
}

#[test]
fn a_fatal_frame_becomes_the_boot_error() {
    let stream = r#"{"t":"fatal","message":"Exec could not start the coding agent host."}"#;

    let error = handshake(&mut stream.as_bytes(), Duration::from_secs(1)).expect_err("fatal");

    assert_eq!(error, "Exec could not start the coding agent host.");
}

/// The label reaches logs. It must name the operation and nothing else --
/// never the user's task text, a path, or a credential.
#[test]
fn a_request_label_never_carries_arguments() {
    let frame = host::request(
        "r1",
        HarnessRequest::SessionSendRequest(protocol::SessionSendRequest {
            exec_turn_id: "turn-1".into(),
            op: "session.send".into(),
            session_id: "conversation-1".into(),
            text: "my secret task text".into(),
            effort: None,
        }),
    );

    assert_eq!(request_label(&frame), "session.send");
}

#[test]
fn interrupt_respond_and_close_use_the_reserved_lane() {
    let interrupt = host::request(
        "r1",
        HarnessRequest::SessionInterruptRequest(protocol::SessionInterruptRequest {
            op: "session.interrupt".into(),
            session_id: "c1".into(),
        }),
    );
    let send = host::request(
        "r2",
        HarnessRequest::SessionSendRequest(protocol::SessionSendRequest {
            exec_turn_id: "turn-1".into(),
            op: "session.send".into(),
            session_id: "c1".into(),
            text: "go".into(),
            effort: None,
        }),
    );

    assert!(is_priority(&interrupt));
    assert!(!is_priority(&send));
}

#[test]
fn request_errors_describe_themselves_without_developer_terms() {
    let forbidden = [
        "harness-host",
        "local service",
        "handshake",
        "transport",
        "rejected",
        "bridge",
    ];
    for error in [
        RequestError::Rejected,
        RequestError::TimedOut,
        RequestError::Disconnected,
    ] {
        let message = error.user_message().to_lowercase();
        for term in forbidden {
            assert!(
                !message.contains(term),
                "user copy must not contain '{term}': {message}"
            );
        }
        assert!(error.retryable());
    }
}

/// End-to-end lifecycle against the real Harness Host process.
///
/// Everything above tests one layer in isolation. This one proves the layers
/// actually fit: a real `tsx` child, a real handshake over real pipes, a real
/// correlated request, and a bounded shutdown that leaves no process behind.
///
/// Skipped rather than failed when the core package has no installed
/// `node_modules`, because a missing dev dependency is an environment
/// problem, not a regression in this code.
#[tokio::test]
async fn the_real_host_process_handshakes_answers_and_shuts_down() {
    let Ok(core_root) = resolve_core_root() else {
        eprintln!("skipping: exec-core package not found");
        return;
    };
    if !core_root.join("node_modules/.bin/tsx").is_file() {
        eprintln!("skipping: run `make install` to exercise the real host process");
        return;
    }

    let observer = Arc::new(RecordingObserver::default());
    let registry = ChildProcessRegistry::new();
    let bridge = HarnessHostBridge::spawn(
        &core_root,
        registry.clone(),
        observer.clone(),
        HarnessHostLaunchConfig::default(),
    )
    .expect("the real harness host must boot");

    let ready = bridge.ready_info();
    assert_eq!(ready.protocol_version, HARNESS_PROTOCOL_VERSION);
    assert!(
        ready.host_version.starts_with("harness-host/"),
        "unexpected host version: {}",
        ready.host_version
    );

    // No packs are compiled in yet (T4 adds Codex), so an inventory refresh
    // must still succeed and return an empty list rather than an error.
    let response = bridge
        .request(HarnessRequest::InventoryRefreshRequest(
            protocol::InventoryRefreshRequest {
                op: "inventory.refresh".into(),
                harness_id: None,
            },
        ))
        .await
        .expect("inventory.refresh must be answered");
    match response {
        HarnessResponse::InventoryResult(result) => {
            assert_eq!(result.items.len(), ready.packs.len());
        }
        other => panic!("unexpected response: {other:?}"),
    }

    // An unknown harness must come back as a user-safe failure, not a hang.
    let failure = bridge
        .request(HarnessRequest::SessionCreateRequest(
            protocol::SessionCreateRequest {
                custom_mcp_config: None,
                op: "session.create".into(),
                session_id: "conversation-1".into(),
                thread_id: "thread-1".into(),
                harness_id: protocol::HarnessId("not_a_harness".into()),
                worktree_path: core_root.to_string_lossy().into_owned(),
                model_id: None,
                transcript_protocol: None,
                session_mode: None,
                planning_environment: None,
                mcp_token: None,
                file_policy: None,
            },
        ))
        .await
        .expect_err("an unknown harness must fail");
    assert!(
        matches!(&failure, RequestError::Failed(inner) if !inner.message.is_empty()),
        "expected a user-safe failure, got {failure:?}"
    );

    bridge.shutdown();
    assert_eq!(
        registry.live_group_count(),
        0,
        "shutdown must leave no supervised process group behind"
    );
}

#[test]
fn the_core_root_resolver_finds_the_exec_core_package_from_the_crate_dir() {
    let resolved = resolve_core_root().expect("the monorepo layout must resolve");

    assert!(is_exec_core(&resolved.join("package.json")));
}

#[test]
fn physical_sessions_keep_quarantined_bindings_that_current_sessions_hide() {
    let shared = shared_with(Arc::new(RecordingObserver::default()));
    shared.observe_binding_generation("session-b", 1);
    shared.observe_binding_generation("session-a", 2);
    shared
        .quarantined_sessions
        .lock()
        .unwrap()
        .insert("session-b".into());

    // Core still holds the quarantined slot, so its cap must count it.
    assert_eq!(
        shared.physical_session_ids(),
        vec!["session-a", "session-b"]
    );
    assert_eq!(shared.current_session_ids(), vec!["session-a"]);
    shared
        .terminal
        .store(true, std::sync::atomic::Ordering::Release);
    assert!(shared.physical_session_ids().is_empty());
}
