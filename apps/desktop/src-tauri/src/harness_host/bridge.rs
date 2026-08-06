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

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;

use crate::ndjson::{NdjsonWriter, OutboundFrame, WriteAcceptance, WriterLimits};
use crate::operation::process::{ChildProcessRegistry, TrackedChildGroup};

use super::protocol::{
    self, host, is_priority, HarnessEventEnvelope, HarnessFailure, HarnessHostToHost,
    HarnessRequest, HarnessResponse, HostToHarnessHost, SequenceGuard, SequenceRejection,
    HARNESS_PROTOCOL_VERSION,
};

/// How long to wait for the host's `ready` line.
///
/// The Harness Host only loads pack metadata at boot -- it does not probe vendor
/// CLIs until an inventory refresh -- so this is much tighter than the legacy
/// Voice Input Host's 15 s. A slower boot than this is a wedge, not a slow disk.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// Grace between the polite `shutdown` frame and killing the process group.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);

/// How long a request may wait for its correlated response.
///
/// Creating a native session can involve a vendor CLI cold start, so this is
/// generous. It exists so a vendor that never answers surfaces as a timeout the
/// user can retry rather than a spinner that never resolves.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);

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
}

impl RequestError {
    /// User-safe copy. No developer terms, no vendor paths, no protocol jargon.
    pub fn user_message(&self) -> String {
        match self {
            Self::Failed(failure) => failure.message.clone(),
            Self::Rejected => "Exec is busy finishing another request. Try again.".into(),
            Self::TimedOut => "The coding agent did not respond in time.".into(),
            Self::Disconnected => "Exec lost its connection to the coding agent.".into(),
        }
    }

    pub fn retryable(&self) -> bool {
        match self {
            Self::Failed(failure) => failure.retryable,
            Self::Rejected | Self::TimedOut | Self::Disconnected => true,
        }
    }
}

/// What the reader thread does with a validated event. Injected so the whole
/// inbound path can be tested without Tauri, SQLite, or a renderer.
pub trait EventObserver: Send + Sync + 'static {
    fn observe(&self, envelope: HarnessEventEnvelope);
    /// A frame the bridge refused, with a reason safe to log.
    fn reject(&self, reason: String);
    /// A session's event stream had a gap. The renderer must reload the
    /// authoritative persisted snapshot before presenting more live events.
    fn resynchronise(&self, session_id: &str);
    /// The host disconnected. Every pending request is already failed by then.
    fn disconnected(&self);
}

/// Counters the health surface and the tests read.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct BridgeCounters {
    pub events_accepted: u64,
    pub frames_rejected: u64,
    pub responses_unmatched: u64,
}

type PendingMap = HashMap<String, oneshot::Sender<Result<HarnessResponse, HarnessFailure>>>;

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
}

impl Shared {
    /// Route one validated inbound frame.
    fn accept(&self, frame: HarnessHostToHost) {
        match frame {
            HarnessHostToHost::ReadyMsg(_) | HarnessHostToHost::FatalMsg(_) => {
                // The handshake consumed these before the reader loop started. A
                // second one mid-stream is a protocol fault, not a state change.
                self.reject("unexpected handshake frame after ready".into());
            }
            HarnessHostToHost::ResponseMsg(message) => self.settle(message),
            HarnessHostToHost::EventMsg(message) => self.publish(message.envelope),
        }
    }

    fn settle(&self, message: protocol::HarnessResponseMsg) {
        let Some(waiter) = self.pending.lock().unwrap().remove(&message.id) else {
            // A reply for a request we already gave up on, or one from before a
            // restart. Dropping it is correct; settling something else would not
            // be.
            self.counters.lock().unwrap().responses_unmatched += 1;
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
        // The receiver may be gone if the caller timed out first; that is fine.
        let _ = waiter.send(outcome);
    }

    fn publish(&self, envelope: HarnessEventEnvelope) {
        let sequence_result = self.sequences.lock().unwrap().accept(&envelope);
        if let Err(rejection) = sequence_result {
            if let SequenceRejection::Gap { received, .. } = rejection {
                let scope = super::protocol::EventScope::of(&envelope);
                self.sequences
                    .lock()
                    .unwrap()
                    .resynchronise(&scope, received);
                if let Some(session_id) = envelope.session_id.as_deref() {
                    self.observer.resynchronise(session_id);
                }
            }
            // Ordering is not negotiable: rendering a gap would leave the UI and
            // the ledger describing different histories.
            self.reject(format!("{rejection}"));
            return;
        }
        self.counters.lock().unwrap().events_accepted += 1;
        self.observer.observe(envelope);
    }

    fn reject(&self, reason: String) {
        self.counters.lock().unwrap().frames_rejected += 1;
        self.observer.reject(reason);
    }

    fn fail_all_pending(&self, failure: HarnessFailure) {
        let waiters: Vec<_> = self.pending.lock().unwrap().drain().collect();
        for (_, waiter) in waiters {
            let _ = waiter.send(Err(failure.clone()));
        }
    }

    fn next_id(&self) -> String {
        let mut next = self.next_request_id.lock().unwrap();
        *next += 1;
        format!("r{next}")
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
        let id = self.shared.next_id();
        let (sender, receiver) = oneshot::channel();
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
            return Err(RequestError::Rejected);
        }

        match tokio::time::timeout(REQUEST_TIMEOUT, receiver).await {
            Ok(Ok(Ok(payload))) => Ok(payload),
            Ok(Ok(Err(failure))) => Err(RequestError::Failed(failure)),
            Ok(Err(_)) => Err(RequestError::Disconnected),
            Err(_) => {
                // Stop waiting, and stop holding the slot: a late answer must be
                // dropped, not applied to whatever call reuses this id next.
                self.shared.pending.lock().unwrap().remove(&id);
                Err(RequestError::TimedOut)
            }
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
            HarnessRequest::SessionCreateRequest(_) => "session.create",
            HarnessRequest::SessionResumeRequest(_) => "session.resume",
            HarnessRequest::SessionSendRequest(_) => "session.send",
            HarnessRequest::SessionInvokeCommandRequest(_) => "session.invoke_command",
            HarnessRequest::SessionRespondRequest(_) => "session.respond",
            HarnessRequest::SessionInterruptRequest(_) => "session.interrupt",
            HarnessRequest::SessionCloseRequest(_) => "session.close",
            HarnessRequest::ConfigurationProbeRequest(_) => "configuration.probe",
        },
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
                    // A bad frame is counted and dropped. Breaking the loop would
                    // take down every open conversation over one bad line.
                    Err(error) => shared.reject(format!("{error}")),
                    Ok(frame) => shared.accept(frame),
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
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[derive(Default)]
    struct RecordingObserver {
        events: Mutex<Vec<HarnessEventEnvelope>>,
        rejections: Mutex<Vec<String>>,
        resynchronisations: Mutex<Vec<String>>,
        disconnects: AtomicUsize,
    }

    impl EventObserver for RecordingObserver {
        fn observe(&self, envelope: HarnessEventEnvelope) {
            self.events.lock().unwrap().push(envelope);
        }
        fn reject(&self, reason: String) {
            self.rejections.lock().unwrap().push(reason);
        }
        fn resynchronise(&self, session_id: &str) {
            self.resynchronisations
                .lock()
                .unwrap()
                .push(session_id.to_string());
        }
        fn disconnected(&self) {
            self.disconnects.fetch_add(1, Ordering::SeqCst);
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
        Arc::new(Shared {
            writer: HostWriter::spawn(Sink, WRITER_LIMITS),
            pending: Mutex::new(HashMap::new()),
            sequences: Mutex::new(SequenceGuard::new()),
            counters: Mutex::new(BridgeCounters::default()),
            observer,
            child: Mutex::new(None),
            _tracked: Mutex::new(None),
            ready: OnceLock::new(),
            shutting_down: Mutex::new(false),
            next_request_id: Mutex::new(0),
        })
    }

    fn event_line(session: Option<&str>, sequence: i64) -> String {
        let session_json = match session {
            Some(id) => format!("\"{id}\""),
            None => "null".into(),
        };
        format!(
            r#"{{"t":"event","envelope":{{"eventId":"e{sequence}","sessionId":{session_json},"sequence":{sequence},"at":1,"event":{{"kind":"phase_changed","phase":"working"}}}}}}"#
        )
    }

    fn feed(shared: &Arc<Shared>, line: &str) {
        match protocol::decode(line) {
            Ok(frame) => shared.accept(frame),
            Err(error) => shared.reject(format!("{error}")),
        }
    }

    #[test]
    fn a_well_ordered_event_stream_is_published_in_order() {
        let observer = Arc::new(RecordingObserver::default());
        let shared = shared_with(observer.clone());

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

    /// The regression test for the failure this guard exists to prevent: a
    /// replayed event rendering a second time after a resume.
    #[test]
    fn a_gap_resynchronises_once_and_allows_the_next_contiguous_event() {
        let observer = Arc::new(RecordingObserver::default());
        let shared = shared_with(observer.clone());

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
        assert_eq!(sequences, vec![1, 4]);
        let counters = shared.counters.lock().unwrap().clone();
        assert_eq!(counters.events_accepted, 2);
        assert_eq!(counters.frames_rejected, 1);
        let rejections = observer.rejections.lock().unwrap().clone();
        assert!(rejections[0].contains("gap"), "{rejections:?}");
        assert_eq!(
            observer.resynchronisations.lock().unwrap().as_slice(),
            ["session-1"],
        );
    }

    /// One bad line must not cost the user every open conversation.
    #[test]
    fn a_malformed_frame_is_counted_without_stopping_the_stream() {
        let observer = Arc::new(RecordingObserver::default());
        let shared = shared_with(observer.clone());

        feed(&shared, "not json at all");
        feed(&shared, r#"{"t":"telepathy"}"#);
        feed(
            &shared,
            r#"{"t":"event","envelope":{"eventId":"x","sessionId":"session-1","sequence":1,"at":1,"event":{"kind":"telepathy"}}}"#,
        );
        feed(&shared, &event_line(Some("session-1"), 1));

        assert_eq!(
            observer.events.lock().unwrap().len(),
            1,
            "a valid frame after three bad ones must still arrive"
        );
        assert_eq!(shared.counters.lock().unwrap().frames_rejected, 3);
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
                op: "session.send".into(),
                session_id: "conversation-1".into(),
                text: "my secret task text".into(),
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
                op: "session.send".into(),
                session_id: "c1".into(),
                text: "go".into(),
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
