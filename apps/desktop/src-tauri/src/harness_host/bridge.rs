//! Supervises the Harness Host child process and validates everything it says.
//!
//! Feature: `planning/features/2026-07-30-harness-host.md` (T3).
//! Decision: `planning/decisions/2026-07-30-harness-host-runtime-boundary.md`.
//!
//! This is the trust boundary. Above it, TypeScript talks vendor protocols. Below
//! it, Rust owns the process tree, the worktree allowlist, and durable history.
//! The bridge's job is to make sure nothing crosses that line unchecked.
//!
//! ```text
//!  Tauri command  ->  request(id)  ->  bounded writer  ->  child stdin
//!  Tauri event    <-  validated    <-  reader thread   <-  child stdout
//!                                      |
//!                                      +-- strict frame decode
//!                                      +-- per-scope sequence guard
//!                                      +-- correlated response routing
//! ```
//!
//! Reliability properties, shared with the Voice Input Host bridge rather than
//! reinvented, and all covered by tests:
//!
//! - The child gets its own process group and joins the global child registry, so
//!   app exit terminates the whole tree instead of orphaning `node` to launchd.
//! - The handshake is bounded. A wedged boot fails fast instead of hanging.
//! - Writes go through `crate::ndjson`: bounded lanes, a reserved priority lane
//!   for shutdown/interrupt/approval, and a watchdog that can see a blocked pipe.
//! - A malformed or out-of-order frame is counted and dropped. It never crashes
//!   the reader, and it never reaches the renderer.
//! - Shutdown is polite first, then forceful, so quitting Exec cannot hang.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;

use crate::ndjson::{NdjsonWriter, OutboundFrame, WriteAcceptance, WriterLimits};
use crate::operation::process::{ChildProcessRegistry, TrackedChildGroup};

use super::protocol::{
    self, host, is_priority, HarnessEventEnvelope, HarnessFailure, HarnessHostToHost,
    HarnessRequest, HarnessResponse, HostToHarnessHost, SequenceGuard, HARNESS_PROTOCOL_VERSION,
};

/// How long to wait for the host's `ready` line.
///
/// The Harness Host only loads pack metadata at boot -- it does not probe vendor
/// CLIs until an inventory refresh -- so this is much tighter than the legacy
/// Voice Input Host's 15 s. A slower boot than this is a wedge, not a slow disk.
///
/// Sourced from the generated deadline policy so the renderer's client deadline
/// provably sits above every bound this process enforces.
const HANDSHAKE_TIMEOUT: Duration = super::deadlines::HARNESS_HANDSHAKE_BOUND;

/// Grace between the polite `shutdown` frame and killing the process group.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);

/// How long a request may wait for its correlated response.
///
/// Creating a native session can involve a vendor CLI cold start, so this is
/// generous. It exists so a vendor that never answers surfaces as a timeout the
/// user can retry rather than a spinner that never resolves.
///
/// Sourced from the generated deadline policy; see `deadlines.generated.rs`.
const REQUEST_TIMEOUT: Duration = super::deadlines::HARNESS_BRIDGE_REQUEST_BOUND;

const NORMAL_QUEUE_CAPACITY: usize = 64;
const PRIORITY_QUEUE_CAPACITY: usize = 16;
const WRITER_STALL_TIMEOUT: Duration = Duration::from_secs(5);

const WRITER_LIMITS: WriterLimits = WriterLimits {
    normal_capacity: NORMAL_QUEUE_CAPACITY,
    priority_capacity: PRIORITY_QUEUE_CAPACITY,
    log_tag: "harness-host",
};

/// The Harness Host has no latest-value-wins traffic: every request is a distinct
/// instruction, and coalescing two of them would silently drop user intent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NoCoalescing {}

type HostWriter = NdjsonWriter<NoCoalescing>;

/// What the host reported at boot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostReady {
    pub protocol_version: u32,
    pub host_version: String,
    pub packs: Vec<String>,
}

/// Launch configuration prepared and validated by the desktop host.
///
/// Neither map is logged, emitted to the renderer, or accepted from a renderer
/// command. `sensitive_environment` is intentionally excluded from Debug.
#[derive(Default, Clone)]
pub struct HarnessHostLaunchConfig {
    pub executable_paths: HashMap<String, String>,
    pub sensitive_environment: HashMap<String, String>,
    pub diagnostics_directory: Option<PathBuf>,
    pub diagnostic_channel: String,
}

/// Why a request did not produce a result.
///
/// Not `PartialEq`: the generated `HarnessFailure` is a wire type without value
/// equality, and comparing failures structurally is not something any caller
/// needs. Callers match on the variant.
#[derive(Debug, Clone)]
pub enum RequestError {
    /// The host answered with a failure. Already user-safe.
    Failed(HarnessFailure),
    /// The queue refused the frame: shutting down, or the pipe is wedged.
    Rejected,
    /// No answer within [`REQUEST_TIMEOUT`].
    TimedOut,
    /// The host went away before answering.
    Disconnected,
    /// One conversation was quarantined after an attributable persistence fault.
    Quarantined,
}

impl RequestError {
    /// User-safe copy. No developer terms, no vendor paths, no protocol jargon.
    pub fn user_message(&self) -> String {
        match self {
            Self::Failed(failure) => failure.message.clone(),
            Self::Rejected => "Exec is busy finishing another request. Try again.".into(),
            Self::TimedOut => "The coding agent did not respond in time.".into(),
            Self::Disconnected => "Exec lost its connection to the coding agent.".into(),
            Self::Quarantined => "This coding conversation could not continue. Try again.".into(),
        }
    }

    pub fn retryable(&self) -> bool {
        match self {
            Self::Failed(failure) => failure.retryable,
            Self::Rejected | Self::TimedOut | Self::Disconnected | Self::Quarantined => true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ObserveError {
    SessionFault {
        session_id: String,
        exec_turn_id: Option<String>,
        category: &'static str,
    },
    StoreFault {
        category: &'static str,
    },
}

/// What the reader thread does with a validated event. Injected so the whole
/// inbound path can be tested without Tauri, SQLite, or a renderer.
pub trait EventObserver: Send + Sync + 'static {
    fn observe(&self, envelope: HarnessEventEnvelope) -> Result<(), ObserveError>;
    /// A frame the bridge refused, with a reason safe to log.
    fn reject(&self, reason: String);
    /// Durably quarantine one attributable binding while preserving history.
    fn quarantine(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        category: &'static str,
    ) -> Result<(), ObserveError>;
    /// The host disconnected. Every pending request is already failed by then.
    fn disconnected(&self);
    /// A global fault makes every currently active turn incomplete and ends the epoch.
    fn epoch_failed(&self, active_turns: Vec<(String, String)>, category: &'static str);
    fn content_request(
        &self,
        request: protocol::HarnessContentRequest,
    ) -> Result<protocol::HarnessContentResponse, HarnessFailure>;
}

/// Counters the health surface and the tests read.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct BridgeCounters {
    pub events_accepted: u64,
    pub frames_rejected: u64,
    /// A response whose correlation id had already been settled or abandoned.
    pub responses_unmatched: u64,
    /// Requests that reached their bound without a correlated response. The
    /// signal that a frame was lost or a vendor stopped answering.
    pub requests_timed_out: u64,
    /// Epoch deaths that stranded at least one caller, with how many were
    /// settled as disconnected. Distinguishes a clean exit from a real outage.
    pub disconnects_with_pending_requests: u64,
    pub requests_failed_by_disconnect: u64,
}

type PendingMap = HashMap<String, oneshot::Sender<Result<HarnessResponse, HarnessFailure>>>;

struct ContentJob {
    id: String,
    request: protocol::HarnessContentRequest,
}

struct ContentWorker {
    sender: SyncSender<ContentJob>,
}

impl ContentWorker {
    fn spawn(observer: Arc<dyn EventObserver>, writer: Arc<HostWriter>) -> Self {
        let (sender, receiver) = mpsc::sync_channel::<ContentJob>(4);
        let receiver = Arc::new(Mutex::new(receiver));
        for index in 0..2 {
            let observer = observer.clone();
            let writer = writer.clone();
            let receiver = receiver.clone();
            let _ = std::thread::Builder::new()
                .name(format!("artifact-finalizer-{index}"))
                .spawn(move || loop {
                    let job = receiver.lock().unwrap().recv();
                    let Ok(job) = job else { return };
                    let response = observer.content_request(job.request);
                    let frame = host::content_response(job.id, response);
                    let _ = writer.priority(OutboundFrame {
                        line: encode(&frame),
                        label: "content.response",
                    });
                });
        }
        Self { sender }
    }

    fn submit(&self, job: ContentJob) -> Result<(), Box<ContentJob>> {
        self.sender.try_send(job).map_err(|error| match error {
            TrySendError::Full(job) | TrySendError::Disconnected(job) => Box::new(job),
        })
    }
}

/// Shared state the command surface, the reader thread, and teardown all need.
struct Shared {
    writer: Arc<HostWriter>,
    pending: Mutex<PendingMap>,
    sequences: Mutex<SequenceGuard>,
    counters: Mutex<BridgeCounters>,
    observer: Arc<dyn EventObserver>,
    child: Mutex<Option<Child>>,
    /// Keeps the child's group in the global registry for exit teardown.
    _tracked: Mutex<Option<TrackedChildGroup>>,
    ready: OnceLock<HostReady>,
    shutting_down: Mutex<bool>,
    next_request_id: Mutex<u64>,
    quarantined_sessions: Mutex<HashSet<String>>,
    active_turns: Mutex<HashMap<String, String>>,
    binding_generations: Mutex<HashMap<String, i64>>,
    content_worker: ContentWorker,
}

impl Shared {
    fn current_session_ids(&self) -> Vec<String> {
        let generations = self.binding_generations.lock().unwrap();
        let quarantined = self.quarantined_sessions.lock().unwrap();
        let mut ids: Vec<String> = generations
            .keys()
            .filter(|session_id| !quarantined.contains(*session_id))
            .cloned()
            .collect();
        ids.sort();
        ids
    }

    /// Route one validated inbound frame.
    fn accept(&self, frame: HarnessHostToHost) -> bool {
        match frame {
            HarnessHostToHost::ReadyMsg(_) | HarnessHostToHost::FatalMsg(_) => {
                // The handshake consumed these before the reader loop started. A
                // second one mid-stream is a protocol fault, not a state change.
                self.reject("unexpected handshake frame after ready".into());
                true
            }
            HarnessHostToHost::ResponseMsg(message) => {
                self.settle(message);
                true
            }
            HarnessHostToHost::EventMsg(message) => self.publish(message.envelope),
            HarnessHostToHost::ContentRequestMsg(message) => self.dispatch_content(message),
        }
    }

    fn dispatch_content(&self, message: protocol::HarnessContentRequestMsg) -> bool {
        let (session_id, generation, exec_turn_id) = content_owner(&message.payload);
        let quarantined = self
            .quarantined_sessions
            .lock()
            .unwrap()
            .contains(session_id);
        let expected_generation = self
            .binding_generations
            .lock()
            .unwrap()
            .get(session_id)
            .copied();
        let expected_turn = self.active_turns.lock().unwrap().get(session_id).cloned();
        if quarantined
            || expected_generation != Some(generation)
            || expected_turn.as_deref() != Some(exec_turn_id)
        {
            let failure = HarnessFailure {
                code: protocol::HarnessFailureCode::InvalidRequest,
                message: "This local output no longer belongs to the active task.".into(),
                retryable: false,
            };
            let frame = host::content_response(message.id, Err(failure));
            return self.writer.priority(OutboundFrame {
                line: encode(&frame),
                label: "content.response",
            }) != WriteAcceptance::Rejected;
        }
        let job = ContentJob {
            id: message.id,
            request: message.payload,
        };
        let Err(job) = self.content_worker.submit(job) else {
            return true;
        };
        let failure = HarnessFailure {
            code: protocol::HarnessFailureCode::InternalError,
            message: "Local output is busy. Try again.".into(),
            retryable: true,
        };
        let frame = host::content_response(job.id, Err(failure));
        self.writer.priority(OutboundFrame {
            line: encode(&frame),
            label: "content.response",
        }) != WriteAcceptance::Rejected
    }

    fn settle(&self, message: protocol::HarnessResponseMsg) {
        let waiter = { self.pending.lock().unwrap().remove(&message.id) };
        let Some(waiter) = waiter else {
            // A reply for a request we already gave up on, or one from before a
            // restart. A late successful create/resume owns a native resource,
            // so close that session instead of leaking it. Every other payload
            // is safe to drop; settling something else would not be.
            self.counters.lock().unwrap().responses_unmatched += 1;
            if message.ok {
                if let Some(HarnessResponse::SessionReadyResult(ready)) = &message.payload {
                    self.enqueue_session_shutdown(&ready.binding.session_id);
                }
            }
            return;
        };
        let outcome = if message.ok {
            match message.payload {
                Some(payload) => Ok(payload),
                None => Err(HarnessFailure {
                    code: protocol::HarnessFailureCode::InternalError,
                    message: "The coding agent returned an empty result.".into(),
                    retryable: true,
                }),
            }
        } else {
            Err(message.error.unwrap_or(HarnessFailure {
                code: protocol::HarnessFailureCode::InternalError,
                message: "The coding agent could not complete that request.".into(),
                retryable: true,
            }))
        };
        let ready_binding = match &outcome {
            Ok(HarnessResponse::SessionReadyResult(ready)) => Some((
                ready.binding.session_id.clone(),
                ready.binding.binding_generation,
            )),
            _ => None,
        };
        // A task can be cancelled after enqueue without taking the timeout path.
        // If its receiver is gone, reclaim a successfully created session here.
        if waiter.send(outcome).is_ok() {
            if let Some((session_id, generation)) = ready_binding {
                self.observe_binding_generation(&session_id, generation);
            }
        } else if let Some((session_id, _)) = ready_binding {
            self.enqueue_session_shutdown(&session_id);
        }
    }

    fn publish(&self, envelope: HarnessEventEnvelope) -> bool {
        if let Some(session_id) = envelope.session_id.as_ref() {
            let Some(generation) = envelope.binding_generation else {
                self.reject("session event has no binding generation".into());
                return true;
            };
            let expected = self
                .binding_generations
                .lock()
                .unwrap()
                .get(session_id)
                .copied();
            // Only a `session.ready` reply to a request this process actually made
            // may establish a binding. An inbound event must never do so, or a
            // confused host could resurrect a conversation the desktop fenced off.
            if expected != Some(generation) {
                self.reject(if expected.is_some_and(|value| generation < value) {
                    "event from stale binding generation".into()
                } else {
                    "event from unobserved binding generation".into()
                });
                return true;
            }
        }
        if envelope.session_id.as_ref().is_some_and(|session_id| {
            self.quarantined_sessions
                .lock()
                .unwrap()
                .contains(session_id)
        }) {
            self.reject("event for quarantined session".into());
            return true;
        }
        let sequence_result = self.sequences.lock().unwrap().accept(&envelope);
        if let Err(rejection) = sequence_result {
            // The counters are the only evidence for why a stream was refused, and
            // they carry no user content, so they belong in the diagnostic.
            eprintln!(
                "[harness-host] event stream refused for {}: {rejection}",
                envelope.session_id.as_deref().unwrap_or("host")
            );
            let Some(session_id) = envelope.session_id.as_deref() else {
                return self.fail_epoch("host_sequence_fault");
            };
            return self.quarantine_session(
                session_id,
                envelope.exec_turn_id.as_deref(),
                match rejection {
                    super::protocol::SequenceRejection::Gap { .. } => "event_sequence_gap",
                    super::protocol::SequenceRejection::Replay { .. } => "event_sequence_replay",
                    super::protocol::SequenceRejection::NotPositive { .. } => {
                        "event_sequence_non_positive"
                    }
                },
            );
        }
        match self.observer.observe(envelope.clone()) {
            Ok(()) => {
                self.counters.lock().unwrap().events_accepted += 1;
                self.track_active_turn(&envelope);
                true
            }
            Err(ObserveError::SessionFault {
                session_id,
                exec_turn_id,
                category,
            }) => self.quarantine_session(&session_id, exec_turn_id.as_deref(), category),
            Err(ObserveError::StoreFault { category }) => self.fail_epoch(category),
        }
    }

    fn quarantine_session(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        category: &'static str,
    ) -> bool {
        if let Err(ObserveError::StoreFault { category }) =
            self.observer.quarantine(session_id, exec_turn_id, category)
        {
            return self.fail_epoch(category);
        }
        self.quarantined_sessions
            .lock()
            .unwrap()
            .insert(session_id.to_owned());
        if let Some(exec_turn_id) = exec_turn_id {
            self.active_turns
                .lock()
                .unwrap()
                .insert(session_id.to_owned(), exec_turn_id.to_owned());
        }
        self.reject(format!("session quarantined: {category}"));
        self.enqueue_session_shutdown(session_id);
        true
    }

    fn fail_epoch(&self, category: &'static str) -> bool {
        self.reject(format!("host epoch fault: {category}"));
        let active_turns = self
            .active_turns
            .lock()
            .unwrap()
            .iter()
            .map(|(session, turn)| (session.clone(), turn.clone()))
            .collect();
        self.observer.epoch_failed(active_turns, category);
        if let Some(mut child) = self.child.lock().unwrap().take() {
            kill_tree(&mut child);
        }
        false
    }

    fn handle_decode_fault(&self, line: &str, reason: String) -> bool {
        let attribution = serde_json::from_str::<serde_json::Value>(line)
            .ok()
            .filter(|value| value.get("t").and_then(serde_json::Value::as_str) == Some("event"))
            .and_then(|value| value.get("envelope").cloned())
            .and_then(|envelope| {
                let session_id = envelope.get("sessionId")?.as_str()?.to_owned();
                let generation = envelope.get("bindingGeneration")?.as_i64()?;
                let exec_turn_id = envelope
                    .get("execTurnId")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_owned);
                Some((session_id, generation, exec_turn_id))
            });
        let Some((session_id, generation, exec_turn_id)) = attribution else {
            self.reject(reason);
            return self.fail_epoch("unattributable_frame");
        };
        let expected = self
            .binding_generations
            .lock()
            .unwrap()
            .get(&session_id)
            .copied();
        if expected.is_some_and(|current| generation < current) {
            self.reject("malformed event from stale binding generation".into());
            return true;
        }
        self.reject(reason);
        self.quarantine_session(
            &session_id,
            exec_turn_id.as_deref(),
            "event_semantic_validation",
        )
    }

    fn observe_binding_generation(&self, session_id: &str, generation: i64) {
        let mut generations = self.binding_generations.lock().unwrap();
        let current = generations.get(session_id).copied();
        if current.is_some_and(|value| generation <= value) {
            return;
        }
        generations.insert(session_id.to_owned(), generation);
        drop(generations);
        self.quarantined_sessions.lock().unwrap().remove(session_id);
        self.sequences.lock().unwrap().forget_session(session_id);
        self.active_turns.lock().unwrap().remove(session_id);
    }

    fn track_active_turn(&self, envelope: &HarnessEventEnvelope) {
        let (Some(session_id), Some(exec_turn_id)) =
            (envelope.session_id.as_ref(), envelope.exec_turn_id.as_ref())
        else {
            return;
        };
        let terminal = matches!(
            &envelope.event,
            protocol::HarnessEvent::TurnEvent(event)
                if event.status != protocol::TurnEventStatus::Started
        );
        if terminal {
            self.active_turns.lock().unwrap().remove(session_id);
        } else {
            self.active_turns
                .lock()
                .unwrap()
                .insert(session_id.clone(), exec_turn_id.clone());
        }
    }

    fn enqueue_session_shutdown(&self, session_id: &str) {
        for request in [
            HarnessRequest::SessionInterruptRequest(protocol::SessionInterruptRequest {
                op: "session.interrupt".into(),
                session_id: session_id.to_owned(),
            }),
            HarnessRequest::SessionCloseRequest(protocol::SessionCloseRequest {
                op: "session.close".into(),
                session_id: session_id.to_owned(),
            }),
        ] {
            let mut next = self.next_request_id.lock().unwrap();
            let candidate = *next + 1;
            let frame = host::request(format!("r{candidate}"), request);
            let acceptance = self.writer.priority(OutboundFrame {
                line: encode(&frame),
                label: request_label(&frame),
            });
            if acceptance != WriteAcceptance::Rejected {
                *next = candidate;
            }
        }
    }

    fn reject(&self, reason: String) {
        self.counters.lock().unwrap().frames_rejected += 1;
        self.observer.reject(reason);
    }

    /// Settle every caller still waiting, because the epoch that owed them a
    /// response is gone. Silence here would leave each one waiting for its full
    /// deadline for an answer that can never arrive.
    fn fail_all_pending(&self, failure: HarnessFailure) {
        let waiters: Vec<_> = self.pending.lock().unwrap().drain().collect();
        if !waiters.is_empty() {
            let mut counters = self.counters.lock().unwrap();
            counters.disconnects_with_pending_requests += 1;
            counters.requests_failed_by_disconnect += waiters.len() as u64;
        }
        for (_, waiter) in waiters {
            let _ = waiter.send(Err(failure.clone()));
        }
    }
}

fn content_owner(request: &protocol::HarnessContentRequest) -> (&str, i64, &str) {
    match request {
        protocol::HarnessContentRequest::OpenRequest(request) => (
            &request.session_id,
            request.binding_generation,
            &request.exec_turn_id,
        ),
        protocol::HarnessContentRequest::CloseRequest(request) => (
            &request.session_id,
            request.binding_generation,
            &request.exec_turn_id,
        ),
        protocol::HarnessContentRequest::AbortRequest(request) => (
            &request.session_id,
            request.binding_generation,
            &request.exec_turn_id,
        ),
    }
}

/// The Harness Host seam.
pub struct HarnessHostBridge {
    shared: Arc<Shared>,
}

impl HarnessHostBridge {
    /// Spawn the Harness Host and complete the handshake.
    ///
    /// `Err` means there is no host: spawn failed, the handshake timed out, the
    /// host sent `fatal`, or the protocol versions disagree. The caller decides
    /// what the user sees; that wiring deliberately does not live here.
    pub fn spawn(
        core_root: &Path,
        registry: Arc<ChildProcessRegistry>,
        observer: Arc<dyn EventObserver>,
        launch_config: HarnessHostLaunchConfig,
    ) -> Result<Self, String> {
        let tsx = core_root.join("node_modules/.bin/tsx");
        let mut command = Command::new(&tsx);
        command
            .arg("src/harness-host/main.ts")
            .current_dir(core_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped()) // protocol ONLY
            .stderr(Stdio::piped()); // diagnostics, forwarded to our log

        if !launch_config.executable_paths.is_empty() {
            let encoded = serde_json::to_string(&launch_config.executable_paths)
                .map_err(|_| "could not prepare the coding agent settings".to_string())?;
            command.env("EXEC_HARNESS_EXECUTABLES_JSON", encoded);
        }
        if let Some(directory) = launch_config
            .diagnostics_directory
            .as_ref()
            .and_then(|path| path.to_str())
        {
            command.env("EXEC_DIAGNOSTICS_DIR", directory);
        }
        if matches!(
            launch_config.diagnostic_channel.as_str(),
            "development" | "packaged"
        ) {
            command.env("EXEC_BUILD_CHANNEL", &launch_config.diagnostic_channel);
        }
        command.envs(&launch_config.sensitive_environment);

        // `tsx` is a wrapper that spawns the real `node`, and adapters will spawn
        // vendor CLIs below that. Only a process group makes the whole tree
        // reachable by one signal, which is what keeps a wedged vendor process
        // from surviving app exit and holding a worktree open.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }

        let mut child = command
            .spawn()
            .map_err(|error| format!("failed to start the coding agent host: {error}"))?;
        let tracked = registry.track_group(child.id());

        let stdout = child.stdout.take().expect("stdout was piped");
        let stderr = child.stderr.take().expect("stderr was piped");
        let mut stdin = child.stdin.take().expect("stdin was piped");

        // Hello goes out before we wait: the host blocks on it before answering.
        let hello = encode(&host::hello());
        if let Err(error) = stdin
            .write_all(hello.as_bytes())
            .and_then(|()| stdin.flush())
        {
            kill_tree(&mut child);
            return Err(format!("failed to greet the coding agent host: {error}"));
        }

        forward_stderr(stderr);
        // A pipe read has no portable deadline. Keep it off the startup worker
        // and receive the outcome with a real timeout; on expiry the process
        // tree is killed, which releases the reader thread at EOF.
        let (handshake_sender, handshake_receiver) = std::sync::mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("harness-host-handshake".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let result = handshake(&mut reader, HANDSHAKE_TIMEOUT);
                let _ = handshake_sender.send((result, reader));
            })
            .map_err(|error| format!("could not start coding agent host reader: {error}"))?;
        let (ready, reader) = match handshake_receiver.recv_timeout(HANDSHAKE_TIMEOUT) {
            Ok((Ok(ready), reader)) => (ready, reader),
            Ok((Err(error), _reader)) => {
                kill_tree(&mut child);
                return Err(error);
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                kill_tree(&mut child);
                return Err("the coding agent host did not start in time".into());
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                kill_tree(&mut child);
                return Err("the coding agent host stopped before it was ready".into());
            }
        };

        let writer = HostWriter::spawn(stdin, WRITER_LIMITS);
        let content_worker = ContentWorker::spawn(observer.clone(), writer.clone());
        let shared = Arc::new(Shared {
            writer,
            pending: Mutex::new(HashMap::new()),
            sequences: Mutex::new(SequenceGuard::new()),
            counters: Mutex::new(BridgeCounters::default()),
            observer,
            child: Mutex::new(Some(child)),
            _tracked: Mutex::new(Some(tracked)),
            ready: OnceLock::new(),
            shutting_down: Mutex::new(false),
            next_request_id: Mutex::new(0),
            quarantined_sessions: Mutex::new(HashSet::new()),
            active_turns: Mutex::new(HashMap::new()),
            binding_generations: Mutex::new(HashMap::new()),
            content_worker,
        });
        let _ = shared.ready.set(ready);

        spawn_reader(shared.clone(), reader);
        spawn_writer_watchdog(&shared);
        Ok(Self { shared })
    }

    pub fn ready_info(&self) -> HostReady {
        self.shared
            .ready
            .get()
            .cloned()
            .expect("spawn only returns after ready")
    }

    pub fn counters(&self) -> BridgeCounters {
        self.shared.counters.lock().unwrap().clone()
    }

    pub fn transport_healthy(&self) -> bool {
        !self.shared.writer.is_unhealthy()
    }

    /// Send a request and wait for its correlated answer.
    ///
    /// Shutdown, interrupt, and approval answers take the reserved lane, because
    /// those are exactly the cases where waiting behind a backlog *is* the
    /// failure the user is complaining about.
    pub async fn request(&self, payload: HarnessRequest) -> Result<HarnessResponse, RequestError> {
        if *self.shared.shutting_down.lock().unwrap() {
            return Err(RequestError::Rejected);
        }
        if quarantinable_session_id(&payload).is_some_and(|session_id| {
            self.shared
                .quarantined_sessions
                .lock()
                .unwrap()
                .contains(session_id)
        }) {
            return Err(RequestError::Quarantined);
        }
        let reserved_turn = request_turn_owner(&payload)
            .map(|(session_id, exec_turn_id)| (session_id.to_owned(), exec_turn_id.to_owned()));
        if let Some((session_id, exec_turn_id)) = &reserved_turn {
            // The outbound request is the authority for ownership. Content may
            // legitimately arrive before the first durable event, so waiting
            // for an inbound event here creates an undocumented ordering trap.
            self.shared
                .active_turns
                .lock()
                .unwrap()
                .insert(session_id.clone(), exec_turn_id.clone());
        }
        let (sender, receiver) = oneshot::channel();
        // Allocation, waiter registration, and enqueue are one admission
        // transaction. A refused frame does not consume an id, so the receiver
        // can advance its contiguous deduplication floor without guessing that
        // a missing id will never arrive.
        let id = {
            let mut next = self.shared.next_request_id.lock().unwrap();
            let candidate = *next + 1;
            let id = format!("r{candidate}");
            self.shared
                .pending
                .lock()
                .unwrap()
                .insert(id.clone(), sender);
            let frame = host::request(id.clone(), payload);
            let outbound = OutboundFrame {
                line: encode(&frame),
                label: request_label(&frame),
            };
            let acceptance = if is_priority(&frame) {
                self.shared.writer.priority(outbound)
            } else {
                self.shared.writer.normal(outbound)
            };
            if acceptance == WriteAcceptance::Rejected {
                self.shared.pending.lock().unwrap().remove(&id);
                self.rollback_reserved_turn(reserved_turn.as_ref());
                return Err(RequestError::Rejected);
            }
            *next = candidate;
            id
        };

        match tokio::time::timeout(REQUEST_TIMEOUT, receiver).await {
            Ok(Ok(Ok(payload))) => Ok(payload),
            Ok(Ok(Err(failure))) => {
                self.rollback_reserved_turn(reserved_turn.as_ref());
                Err(RequestError::Failed(failure))
            }
            Ok(Err(_)) => {
                self.rollback_reserved_turn(reserved_turn.as_ref());
                Err(RequestError::Disconnected)
            }
            Err(_) => {
                // Stop waiting, and stop holding the slot: a late answer must be
                // dropped, not applied to whatever call reuses this id next.
                //
                // Turn ownership is deliberately NOT released here. We stopped
                // waiting; the native turn may still be running and streaming
                // content, and disowning it would make the bridge reject that
                // work as belonging to no active task.
                self.shared.pending.lock().unwrap().remove(&id);
                self.shared.counters.lock().unwrap().requests_timed_out += 1;
                Err(RequestError::TimedOut)
            }
        }
    }

    fn rollback_reserved_turn(&self, reservation: Option<&(String, String)>) {
        let Some((session_id, exec_turn_id)) = reservation else {
            return;
        };
        let mut active_turns = self.shared.active_turns.lock().unwrap();
        if active_turns.get(session_id) == Some(exec_turn_id) {
            active_turns.remove(session_id);
        }
    }

    /// A session that closed must not have its stale counter reject the first
    /// event of a later conversation that reuses the id.
    pub fn forget_session(&self, session_id: &str) {
        self.shared
            .sequences
            .lock()
            .unwrap()
            .forget_session(session_id);
        self.shared
            .quarantined_sessions
            .lock()
            .unwrap()
            .remove(session_id);
        self.shared.active_turns.lock().unwrap().remove(session_id);
        self.shared
            .binding_generations
            .lock()
            .unwrap()
            .remove(session_id);
    }

    /// Sessions admitted by this exact Host process and not quarantined.
    ///
    /// Durable conversation rows cannot answer this question after a restart:
    /// an idle row may outlive the process that owned it. Binding generations
    /// are installed only by a successful session-ready response in this Host
    /// epoch and are removed on close or bridge replacement, so they are the
    /// narrow authority for whether native work is still attached now.
    pub fn current_session_ids(&self) -> Vec<String> {
        self.shared.current_session_ids()
    }

    pub fn has_active_turns(&self) -> bool {
        !self.shared.active_turns.lock().unwrap().is_empty()
    }

    /// Ask every active native turn to stop when the shared store has made no
    /// progress for the bounded stall interval. Requests use the priority lane
    /// and remain session-scoped; one failed interrupt does not block the rest.
    pub async fn interrupt_active_sessions(&self) {
        let session_ids: Vec<_> = self
            .shared
            .active_turns
            .lock()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        for session_id in session_ids {
            let _ = self
                .request(HarnessRequest::SessionInterruptRequest(
                    protocol::SessionInterruptRequest {
                        op: "session.interrupt".into(),
                        session_id,
                    },
                ))
                .await;
        }
    }

    /// Polite shutdown, then a hard kill. Bounded so app quit cannot hang.
    pub fn shutdown(&self) {
        {
            let mut shutting_down = self.shared.shutting_down.lock().unwrap();
            if *shutting_down {
                return;
            }
            *shutting_down = true;
        }
        self.shared.writer.priority(OutboundFrame {
            line: encode(&host::shutdown()),
            label: "shutdown",
        });
        self.shared.writer.begin_close();
        let drained = self.shared.writer.wait_closed(SHUTDOWN_GRACE);
        if let Some(mut child) = self.shared.child.lock().unwrap().take() {
            if drained {
                // Give the host a moment to exit on its own after draining, then
                // make sure. `try_wait` keeps this from blocking app quit.
                let deadline = Instant::now() + SHUTDOWN_GRACE;
                while Instant::now() < deadline {
                    if matches!(child.try_wait(), Ok(Some(_))) {
                        self.shared._tracked.lock().unwrap().take();
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
            kill_tree(&mut child);
        }
        self.shared._tracked.lock().unwrap().take();
    }
}

impl Drop for HarnessHostBridge {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn encode(frame: &HostToHarnessHost) -> String {
    // Serialising a generated type cannot fail; a panic here would mean the
    // generated schema itself is unserialisable, which a test would have caught.
    let mut line = serde_json::to_string(frame).expect("harness frame serialises");
    line.push('\n');
    line
}

/// A label safe to log: the operation, never its arguments.
fn request_label(frame: &HostToHarnessHost) -> &'static str {
    match frame {
        HostToHarnessHost::HelloMsg(_) => "hello",
        HostToHarnessHost::ShutdownMsg(_) => "shutdown",
        HostToHarnessHost::RequestMsg(message) => match message.payload {
            HarnessRequest::InventoryRefreshRequest(_) => "inventory.refresh",
            HarnessRequest::ModelsListRequest(_) => "models.list",
            HarnessRequest::SessionCreateRequest(_) => "session.create",
            HarnessRequest::SessionResumeRequest(_) => "session.resume",
            HarnessRequest::SessionSendRequest(_) => "session.send",
            HarnessRequest::SessionInvokeCommandRequest(_) => "session.invoke_command",
            HarnessRequest::SessionRespondRequest(_) => "session.respond",
            HarnessRequest::SessionInterruptRequest(_) => "session.interrupt",
            HarnessRequest::SessionReconcileRequest(_) => "session.reconcile",
            HarnessRequest::SessionCloseRequest(_) => "session.close",
            HarnessRequest::ConfigurationProbeRequest(_) => "configuration.probe",
        },
        HostToHarnessHost::ContentResponseMsg(_) => "content.response",
    }
}

fn quarantinable_session_id(request: &HarnessRequest) -> Option<&str> {
    match request {
        HarnessRequest::SessionSendRequest(request) => Some(&request.session_id),
        HarnessRequest::SessionInvokeCommandRequest(request) => Some(&request.session_id),
        HarnessRequest::SessionRespondRequest(request) => Some(&request.session_id),
        HarnessRequest::InventoryRefreshRequest(_)
        | HarnessRequest::ModelsListRequest(_)
        | HarnessRequest::SessionCreateRequest(_)
        | HarnessRequest::SessionResumeRequest(_)
        | HarnessRequest::SessionInterruptRequest(_)
        | HarnessRequest::SessionReconcileRequest(_)
        | HarnessRequest::SessionCloseRequest(_)
        | HarnessRequest::ConfigurationProbeRequest(_) => None,
    }
}

fn request_turn_owner(request: &HarnessRequest) -> Option<(&str, &str)> {
    match request {
        HarnessRequest::SessionSendRequest(request) => {
            Some((&request.session_id, &request.exec_turn_id))
        }
        HarnessRequest::SessionInvokeCommandRequest(request) => {
            Some((&request.session_id, &request.exec_turn_id))
        }
        _ => None,
    }
}

/// Read lines until `ready`, `fatal`, EOF, or the deadline.
///
/// Runs on a dedicated reader thread. The spawning caller uses `recv_timeout`
/// and kills the process tree on expiry, which is the only reliable way to
/// unblock a `read_line` on a pipe.
fn handshake<R: BufRead>(reader: &mut R, timeout: Duration) -> Result<HostReady, String> {
    let deadline = Instant::now() + timeout;
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => return Err("the coding agent host stopped before it was ready".into()),
            Ok(_) => {}
            Err(error) => {
                return Err(format!(
                    "could not read from the coding agent host: {error}"
                ))
            }
        }
        if Instant::now() > deadline {
            return Err("the coding agent host did not start in time".into());
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match protocol::decode(trimmed) {
            Ok(HarnessHostToHost::ReadyMsg(ready)) => {
                let version = u32::try_from(ready.v).unwrap_or(0);
                if version != HARNESS_PROTOCOL_VERSION {
                    return Err(
                        "Exec and its coding agent host are different versions. Restart Exec."
                            .into(),
                    );
                }
                return Ok(HostReady {
                    protocol_version: version,
                    host_version: ready.host_version,
                    packs: ready.packs,
                });
            }
            Ok(HarnessHostToHost::FatalMsg(fatal)) => return Err(fatal.message),
            // Anything else before `ready` is noise. Ignoring it rather than
            // failing keeps a stray diagnostic from blocking boot.
            Ok(_) => continue,
            Err(error) => {
                return Err(format!(
                    "the coding agent host sent an unusable reply: {error}"
                ))
            }
        }
    }
}

fn spawn_reader(shared: Arc<Shared>, reader: BufReader<ChildStdout>) {
    std::thread::Builder::new()
        .name("harness-host-reader".into())
        .spawn(move || {
            let mut lines = reader;
            let mut line = String::new();
            loop {
                line.clear();
                match lines.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                match protocol::decode(trimmed) {
                    Err(error) => {
                        if !shared.handle_decode_fault(trimmed, format!("{error}")) {
                            break;
                        }
                    }
                    Ok(frame) => {
                        if !shared.accept(frame) {
                            break;
                        }
                    }
                }
            }
            shared.fail_all_pending(HarnessFailure {
                code: protocol::HarnessFailureCode::InternalError,
                message: "Exec lost its connection to the coding agent.".into(),
                retryable: true,
            });
            shared.observer.disconnected();
        })
        .expect("harness host reader thread starts");
}

/// Watch for a wedged pipe. A blocked OS write cannot be cancelled, so the only
/// way out is an independent observer that escalates to killing the tree.
fn spawn_writer_watchdog(shared: &Arc<Shared>) {
    let weak = Arc::downgrade(shared);
    std::thread::Builder::new()
        .name("harness-host-writer-watchdog".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_millis(100));
            let Some(shared) = weak.upgrade() else { return };
            if *shared.shutting_down.lock().unwrap() {
                return;
            }
            if !shared.writer.stalled(Instant::now(), WRITER_STALL_TIMEOUT) {
                continue;
            }
            if !shared.writer.claim_watchdog() {
                return;
            }
            eprintln!(
                "[harness-host] writer made no progress for {WRITER_STALL_TIMEOUT:?}; terminating"
            );
            if let Some(mut child) = shared.child.lock().unwrap().take() {
                kill_tree(&mut child);
            }
            return;
        })
        .expect("harness host writer watchdog starts");
}

/// Copy the host's diagnostics into our log. stdout is protocol only, so this is
/// the only channel the host has for anything human-readable.
fn forward_stderr(stderr: std::process::ChildStderr) {
    std::thread::Builder::new()
        .name("harness-host-stderr".into())
        .spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                eprintln!("{}", harness_host_diagnostic(&line));
            }
        })
        .expect("harness host stderr thread starts");
}

fn harness_host_diagnostic(line: &str) -> String {
    if line.starts_with("[harness-host]") {
        line.to_owned()
    } else {
        format!("[harness-host] {line}")
    }
}

/// Kill the whole process group and reap it.
///
/// A negative pid means "the group led by |pid|", so one syscall fells `tsx`, the
/// `node` it wraps, and every vendor CLI beneath. Killing only the wrapper would
/// leave a headless agent running against the user's worktree.
fn kill_tree(child: &mut Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Resolve the `exec-core` package root the host runs from.
pub fn resolve_core_root() -> Result<PathBuf, String> {
    if let Some(root) = std::env::var_os("EXEC_TS_ROOT") {
        return Ok(PathBuf::from(root));
    }
    let mut starts: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            starts.push(dir.to_path_buf());
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        starts.push(cwd);
    }
    for start in &starts {
        let mut dir: Option<&Path> = Some(start);
        while let Some(current) = dir {
            for candidate in [current.to_path_buf(), current.join("packages/core")] {
                if is_exec_core(&candidate.join("package.json")) {
                    return Ok(candidate);
                }
            }
            dir = current.parent();
        }
    }
    Err("could not locate the Exec core package; set EXEC_TS_ROOT".into())
}

fn is_exec_core(package_json: &Path) -> bool {
    std::fs::read_to_string(package_json)
        .ok()
        .and_then(|contents| serde_json::from_str::<serde_json::Value>(&contents).ok())
        .and_then(|value| {
            value
                .get("name")
                .and_then(serde_json::Value::as_str)
                .map(|name| name == "exec-core")
        })
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_host_diagnostics_are_not_labelled_as_errors() {
        assert_eq!(
            harness_host_diagnostic("[harness-host] loaded 3 pack(s)"),
            "[harness-host] loaded 3 pack(s)"
        );
    }
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Condvar;

    type EpochFailure = (Vec<(String, String)>, &'static str);

    #[derive(Default)]
    struct RecordingObserver {
        events: Mutex<Vec<HarnessEventEnvelope>>,
        rejections: Mutex<Vec<String>>,
        quarantines: Mutex<Vec<(String, Option<String>, &'static str)>>,
        disconnects: AtomicUsize,
        next_failure: Mutex<Option<ObserveError>>,
        epoch_failures: Mutex<Vec<EpochFailure>>,
        content_requests: AtomicUsize,
        block_content: AtomicBool,
        content_release: (Mutex<bool>, Condvar),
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
            category: &'static str,
        ) -> Result<(), ObserveError> {
            self.quarantines.lock().unwrap().push((
                session_id.to_owned(),
                exec_turn_id.map(str::to_owned),
                category,
            ));
            Ok(())
        }
        fn disconnected(&self) {
            self.disconnects.fetch_add(1, Ordering::SeqCst);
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

    fn shared_with_writer(
        observer: Arc<RecordingObserver>,
        writer: Arc<HostWriter>,
    ) -> Arc<Shared> {
        let content_worker = ContentWorker::spawn(observer.clone(), writer.clone());
        Arc::new(Shared {
            writer,
            pending: Mutex::new(HashMap::new()),
            sequences: Mutex::new(SequenceGuard::new()),
            counters: Mutex::new(BridgeCounters::default()),
            observer,
            child: Mutex::new(None),
            _tracked: Mutex::new(None),
            ready: OnceLock::new(),
            shutting_down: Mutex::new(false),
            next_request_id: Mutex::new(0),
            quarantined_sessions: Mutex::new(HashSet::new()),
            active_turns: Mutex::new(HashMap::new()),
            binding_generations: Mutex::new(HashMap::new()),
            content_worker,
        })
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
        let generation_json =
            session.map_or_else(String::new, |_| ",\"bindingGeneration\":1".into());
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
                    op: "session.create".into(),
                    session_id: "conversation-1".into(),
                    thread_id: "thread-1".into(),
                    harness_id: protocol::HarnessId("not_a_harness".into()),
                    worktree_path: core_root.to_string_lossy().into_owned(),
                    model_id: None,
                    plan_policy: None,
                    transcript_protocol: None,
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
}
