//! Supervised subprocess execution for finite and managed desktop work.
//!
//! Every child is isolated into its own process group on Unix, both output
//! streams are drained concurrently into bounded tail buffers, and cancellation
//! or deadlines terminate and reap the complete group.

use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::{Child, Command};
use tokio::sync::mpsc;
use tokio::time::{self, Instant};

use super::policy::OperationPolicy;
use super::OperationCancellation;
use crate::reliability::ServiceError;

const READ_CHUNK_BYTES: usize = 8 * 1024;
const PROGRESS_TEXT_BYTES: usize = 4 * 1024;
const PROGRESS_CHANNEL_CAPACITY: usize = 64;
const EXIT_POLL_INTERVAL: Duration = Duration::from_millis(25);
const PIPE_DRAIN_GRACE: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessStream {
    Stdout,
    Stderr,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessProgress {
    pub stream: ProcessStream,
    pub text: String,
}

pub type ProgressCallback = Arc<dyn Fn(ProcessProgress) + Send + Sync + 'static>;

/// Process-wide registry of live supervised child process groups.
///
/// [`run`] owns each child for the lifetime of its operation, but application
/// exit happens on the Tauri event loop *after* async tasks stop being
/// scheduled: a cancellation token flipped at that point may never be observed.
/// This registry keeps the single fact exit teardown needs — the set of live
/// process-group leaders — so quitting Exec terminates owned work synchronously
/// instead of orphaning a clone or scaffold subtree to launchd.
///
/// Children are tracked through an RAII guard, so every `run` exit path
/// (success, failure, cancellation, timeout, early return, panic) untracks
/// exactly once.
#[derive(Debug, Default)]
pub struct ChildProcessRegistry {
    groups: Mutex<HashSet<u32>>,
}

static GLOBAL_CHILD_PROCESSES: OnceLock<Arc<ChildProcessRegistry>> = OnceLock::new();

impl ChildProcessRegistry {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// The registry every supervised child joins unless a test injects its own.
    pub fn global() -> Arc<Self> {
        GLOBAL_CHILD_PROCESSES.get_or_init(Self::new).clone()
    }

    /// Track a long-lived supervised child that this module did not spawn.
    ///
    /// The Harness Host bridge owns its own child lifecycle (it needs the pipes),
    /// but exit teardown must still be able to kill the whole tree, so the group
    /// joins the same registry. Holding the returned guard is what keeps the
    /// registry from outliving the child.
    pub fn track_group(self: &Arc<Self>, process_id: u32) -> TrackedChildGroup {
        self.track(process_id)
    }

    fn track(self: &Arc<Self>, process_id: u32) -> TrackedChildGroup {
        match self.groups.lock() {
            Ok(mut groups) => {
                groups.insert(process_id);
            }
            Err(poisoned) => {
                poisoned.into_inner().insert(process_id);
            }
        }
        TrackedChildGroup {
            registry: self.clone(),
            process_id,
        }
    }

    fn forget(&self, process_id: u32) {
        match self.groups.lock() {
            Ok(mut groups) => {
                groups.remove(&process_id);
            }
            Err(poisoned) => {
                poisoned.into_inner().remove(&process_id);
            }
        }
    }

    /// How many supervised process groups are live.
    ///
    /// Exposed so a bridge's teardown test can assert "no orphan left behind"
    /// against the registry exit teardown actually reads, rather than against a
    /// separate bookkeeping copy that could disagree with it.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn live_group_count(&self) -> usize {
        self.snapshot().len()
    }

    fn snapshot(&self) -> Vec<u32> {
        match self.groups.lock() {
            Ok(groups) => groups.iter().copied().collect(),
            Err(poisoned) => poisoned.into_inner().iter().copied().collect(),
        }
    }

    /// Synchronously terminate every live supervised process group.
    ///
    /// Exit teardown runs on the event loop and therefore must not await. This
    /// escalates TERM → bounded grace → KILL within `grace` wall-clock and
    /// returns how many groups it signalled. Reaping is intentionally left to
    /// the OS: the desktop process exits immediately afterwards, so any
    /// remaining zombie is reparented and reaped by init/launchd.
    pub fn terminate_all(&self, grace: Duration) -> usize {
        let groups = self.snapshot();
        if groups.is_empty() {
            return 0;
        }
        for process_id in &groups {
            terminate_group(*process_id, false);
        }
        let deadline = std::time::Instant::now() + grace;
        while std::time::Instant::now() < deadline {
            if groups.iter().all(|process_id| !group_is_alive(*process_id)) {
                return groups.len();
            }
            std::thread::sleep(EXIT_POLL_INTERVAL);
        }
        for process_id in &groups {
            if group_is_alive(*process_id) {
                terminate_group(*process_id, true);
            }
        }
        groups.len()
    }

    #[cfg(test)]
    fn tracked_count(&self) -> usize {
        self.snapshot().len()
    }
}

/// Untracks its process group on drop so the registry can never outlive the
/// child it describes and leak a stale PID into exit teardown.
pub struct TrackedChildGroup {
    registry: Arc<ChildProcessRegistry>,
    process_id: u32,
}

impl Drop for TrackedChildGroup {
    fn drop(&mut self) {
        self.registry.forget(self.process_id);
    }
}

#[derive(Clone)]
pub struct ProcessSpec {
    pub program: OsString,
    pub args: Vec<OsString>,
    pub cwd: Option<PathBuf>,
    pub env: HashMap<OsString, OsString>,
    pub policy: OperationPolicy,
    pub output_limit_bytes: usize,
    pub progress: Option<ProgressCallback>,
    /// Registry this child's process group joins while it runs. Defaults to the
    /// process-wide registry so exit teardown sees every supervised child;
    /// tests inject an isolated registry to stay independent of global state.
    pub registry: Arc<ChildProcessRegistry>,
}

impl std::fmt::Debug for ProcessSpec {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ProcessSpec")
            .field("program", &self.program)
            .field("args_count", &self.args.len())
            .field("cwd", &self.cwd)
            .field("env_keys", &self.env.keys().collect::<Vec<_>>())
            .field("policy", &self.policy)
            .field("output_limit_bytes", &self.output_limit_bytes)
            .field("has_progress_callback", &self.progress.is_some())
            .finish()
    }
}

impl ProcessSpec {
    pub fn new(program: impl Into<OsString>, policy: OperationPolicy) -> Self {
        Self {
            program: program.into(),
            args: Vec::new(),
            cwd: None,
            env: HashMap::new(),
            policy,
            output_limit_bytes: 1024 * 1024,
            progress: None,
            registry: ChildProcessRegistry::global(),
        }
    }

    pub fn args<I, S>(mut self, args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        self.args = args.into_iter().map(Into::into).collect();
        self
    }

    pub fn cwd(mut self, cwd: impl Into<PathBuf>) -> Self {
        self.cwd = Some(cwd.into());
        self
    }

    pub fn env(mut self, key: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.insert(key.into(), value.into());
        self
    }

    pub fn output_limit_bytes(mut self, bytes: usize) -> Self {
        self.output_limit_bytes = bytes.max(1);
        self
    }

    pub fn on_progress(mut self, callback: ProgressCallback) -> Self {
        self.progress = Some(callback);
        self
    }

    #[cfg(test)]
    fn registry(mut self, registry: Arc<ChildProcessRegistry>) -> Self {
        self.registry = registry;
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessOutput {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessFailureKind {
    Spawn,
    Exit,
    Cancelled,
    InactivityTimeout,
    HardTimeout,
    Termination,
}

#[derive(Debug, Clone)]
pub struct ProcessFailure {
    pub kind: ProcessFailureKind,
    pub error: ServiceError,
    /// Bounded private diagnostics. T15 wires this to redacted correlation
    /// logging; it is intentionally never copied into the user-safe error.
    #[allow(dead_code)]
    pub output: Option<ProcessOutput>,
}

impl ProcessFailure {
    fn without_output(kind: ProcessFailureKind, error: ServiceError) -> Self {
        Self {
            kind,
            error,
            output: None,
        }
    }
}

#[derive(Debug)]
struct BoundedTail {
    bytes: VecDeque<u8>,
    limit: usize,
    truncated: bool,
}

impl BoundedTail {
    fn new(limit: usize) -> Self {
        Self {
            bytes: VecDeque::with_capacity(limit.min(64 * 1024)),
            limit,
            truncated: false,
        }
    }

    fn push(&mut self, chunk: &[u8]) {
        if chunk.len() >= self.limit {
            self.bytes.clear();
            self.bytes.extend(
                chunk[chunk.len().saturating_sub(self.limit)..]
                    .iter()
                    .copied(),
            );
            self.truncated = true;
            return;
        }
        let overflow = self
            .bytes
            .len()
            .saturating_add(chunk.len())
            .saturating_sub(self.limit);
        if overflow > 0 {
            self.bytes.drain(..overflow);
            self.truncated = true;
        }
        self.bytes.extend(chunk.iter().copied());
    }

    fn snapshot(&self) -> (String, bool) {
        let bytes = self.bytes.iter().copied().collect::<Vec<_>>();
        (String::from_utf8_lossy(&bytes).into_owned(), self.truncated)
    }
}

#[derive(Debug)]
struct Captures {
    stdout: BoundedTail,
    stderr: BoundedTail,
}

#[derive(Debug)]
struct ProgressChunk {
    stream: ProcessStream,
    text: String,
}

/// Run one process under cancellation and progress-aware deadline supervision.
/// Non-zero exit is a structured failure; raw output stays on `ProcessFailure`
/// for bounded diagnostics and must not be copied directly into user messages.
pub async fn run(
    spec: ProcessSpec,
    cancellation: Option<OperationCancellation>,
) -> Result<ProcessOutput, ProcessFailure> {
    let mut command = Command::new(&spec.program);
    command
        .args(&spec.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(cwd) = &spec.cwd {
        command.current_dir(cwd);
    }
    command.envs(&spec.env);
    configure_process_group(&mut command);

    let mut child = command.spawn().map_err(|_| {
        ProcessFailure::without_output(
            ProcessFailureKind::Spawn,
            ServiceError::new(
                "process_failed",
                "The required process could not be started.",
                true,
            ),
        )
    })?;
    // Track before any other fallible step so exit teardown can reach this
    // child even if pipe setup fails; the guard untracks on every return path.
    let _tracked = child.id().map(|process_id| spec.registry.track(process_id));
    let stdout = child.stdout.take().ok_or_else(|| {
        ProcessFailure::without_output(ProcessFailureKind::Spawn, ServiceError::internal())
    })?;
    let stderr = child.stderr.take().ok_or_else(|| {
        ProcessFailure::without_output(ProcessFailureKind::Spawn, ServiceError::internal())
    })?;

    let captures = Arc::new(Mutex::new(Captures {
        stdout: BoundedTail::new(spec.output_limit_bytes),
        stderr: BoundedTail::new(spec.output_limit_bytes),
    }));
    let (progress_sender, mut progress_receiver) = mpsc::channel(PROGRESS_CHANNEL_CAPACITY);
    let stdout_task = tokio::spawn(drain_pipe(
        stdout,
        ProcessStream::Stdout,
        captures.clone(),
        progress_sender.clone(),
    ));
    let stderr_task = tokio::spawn(drain_pipe(
        stderr,
        ProcessStream::Stderr,
        captures.clone(),
        progress_sender,
    ));

    let started = Instant::now();
    let hard_deadline = started + spec.policy.hard_timeout;
    let mut last_progress = started;
    let mut cancellation = cancellation;
    let mut poll = time::interval(EXIT_POLL_INTERVAL);
    poll.set_missed_tick_behavior(time::MissedTickBehavior::Delay);

    let failure_kind = loop {
        let idle_deadline = last_progress + spec.policy.inactivity_timeout;
        tokio::select! {
            biased;
            _ = wait_for_cancellation(&mut cancellation) => break Some(ProcessFailureKind::Cancelled),
            Some(progress) = progress_receiver.recv() => {
                last_progress = Instant::now();
                if let Some(callback) = &spec.progress {
                    callback(ProcessProgress { stream: progress.stream, text: progress.text });
                }
            }
            _ = time::sleep_until(idle_deadline) => break Some(ProcessFailureKind::InactivityTimeout),
            _ = time::sleep_until(hard_deadline) => break Some(ProcessFailureKind::HardTimeout),
            _ = poll.tick() => {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        finish_pipe_tasks(stdout_task, stderr_task).await;
                        let output = output_snapshot(&captures, status.code());
                        if status.success() {
                            return Ok(output);
                        }
                        return Err(ProcessFailure {
                            kind: ProcessFailureKind::Exit,
                            error: ServiceError::new(
                                "process_failed",
                                "The process did not complete successfully.",
                                true,
                            ),
                            output: Some(output),
                        });
                    }
                    Ok(None) => {}
                    Err(_) => break Some(ProcessFailureKind::Termination),
                }
            }
        }
    };

    let kind = failure_kind.expect("supervisor loop exits only with a failure kind");
    let termination_result = terminate_process_tree(&mut child, spec.policy.cancel_grace).await;
    finish_pipe_tasks(stdout_task, stderr_task).await;
    let output = output_snapshot(&captures, termination_result.exit_code);
    if let Some(error) = termination_result.error {
        return Err(ProcessFailure {
            kind: ProcessFailureKind::Termination,
            error,
            output: Some(output),
        });
    }
    let error = match kind {
        ProcessFailureKind::Cancelled => {
            ServiceError::new("cancelled", "The operation was cancelled.", false)
        }
        ProcessFailureKind::InactivityTimeout => ServiceError::new(
            "idle_timed_out",
            "The process stopped making progress and was stopped.",
            true,
        ),
        ProcessFailureKind::HardTimeout => ServiceError::new(
            "timed_out",
            "The process exceeded its maximum safe duration and was stopped.",
            true,
        ),
        ProcessFailureKind::Termination => ServiceError::new(
            "process_failed",
            "The process could not be monitored safely.",
            true,
        ),
        ProcessFailureKind::Spawn | ProcessFailureKind::Exit => unreachable!(),
    };
    Err(ProcessFailure {
        kind,
        error,
        output: Some(output),
    })
}

async fn wait_for_cancellation(cancellation: &mut Option<OperationCancellation>) {
    match cancellation {
        Some(token) => token.cancelled().await,
        None => std::future::pending::<()>().await,
    }
}

async fn drain_pipe<R: AsyncRead + Unpin>(
    mut reader: R,
    stream: ProcessStream,
    captures: Arc<Mutex<Captures>>,
    progress_sender: mpsc::Sender<ProgressChunk>,
) {
    let mut buffer = [0_u8; READ_CHUNK_BYTES];
    loop {
        let count = match reader.read(&mut buffer).await {
            Ok(0) | Err(_) => return,
            Ok(count) => count,
        };
        let chunk = &buffer[..count];
        if let Ok(mut captures) = captures.lock() {
            match stream {
                ProcessStream::Stdout => captures.stdout.push(chunk),
                ProcessStream::Stderr => captures.stderr.push(chunk),
            }
        }
        if chunk.iter().any(|byte| !byte.is_ascii_whitespace()) {
            let text_bytes = &chunk[..chunk.len().min(PROGRESS_TEXT_BYTES)];
            let _ = progress_sender.try_send(ProgressChunk {
                stream,
                text: String::from_utf8_lossy(text_bytes).into_owned(),
            });
        }
    }
}

async fn finish_pipe_tasks(
    mut stdout_task: tokio::task::JoinHandle<()>,
    mut stderr_task: tokio::task::JoinHandle<()>,
) {
    if time::timeout(PIPE_DRAIN_GRACE, async {
        let _ = (&mut stdout_task).await;
        let _ = (&mut stderr_task).await;
    })
    .await
    .is_err()
    {
        stdout_task.abort();
        stderr_task.abort();
    }
}

fn output_snapshot(captures: &Arc<Mutex<Captures>>, exit_code: Option<i32>) -> ProcessOutput {
    let captures = match captures.lock() {
        Ok(captures) => captures,
        Err(poisoned) => poisoned.into_inner(),
    };
    let (stdout, stdout_truncated) = captures.stdout.snapshot();
    let (stderr, stderr_truncated) = captures.stderr.snapshot();
    ProcessOutput {
        exit_code,
        stdout,
        stderr,
        stdout_truncated,
        stderr_truncated,
    }
}

#[derive(Debug)]
struct TerminationResult {
    exit_code: Option<i32>,
    error: Option<ServiceError>,
}

#[cfg(unix)]
async fn terminate_process_tree(child: &mut Child, grace: Duration) -> TerminationResult {
    let Some(process_id) = child.id() else {
        return already_exited_result(child);
    };

    terminate_group(process_id, false);
    let grace_deadline = Instant::now() + grace;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return TerminationResult {
                    exit_code: status.code(),
                    error: None,
                };
            }
            Ok(None) if Instant::now() < grace_deadline => time::sleep(EXIT_POLL_INTERVAL).await,
            Ok(None) => break,
            Err(_) => return unsafe_termination_result(),
        }
    }

    terminate_group(process_id, true);
    reap_with_timeout(child).await
}

#[cfg(windows)]
async fn terminate_process_tree(child: &mut Child, _grace: Duration) -> TerminationResult {
    let Some(process_id) = child.id() else {
        return already_exited_result(child);
    };
    // Reuse the one shared tree-termination primitive. It waits on a helper
    // process, so run it off the async worker rather than blocking the runtime.
    if tokio::task::spawn_blocking(move || terminate_group(process_id, true))
        .await
        .is_err()
    {
        let _ = child.start_kill();
    }
    reap_with_timeout(child).await
}

#[cfg(not(any(unix, windows)))]
async fn terminate_process_tree(child: &mut Child, _grace: Duration) -> TerminationResult {
    if child.start_kill().is_err() {
        return unsafe_termination_result();
    }
    reap_with_timeout(child).await
}

fn already_exited_result(child: &mut Child) -> TerminationResult {
    TerminationResult {
        exit_code: child
            .try_wait()
            .ok()
            .flatten()
            .and_then(|status| status.code()),
        error: None,
    }
}

fn unsafe_termination_result() -> TerminationResult {
    TerminationResult {
        exit_code: None,
        error: Some(ServiceError::new(
            "process_failed",
            "The process could not be stopped safely.",
            false,
        )),
    }
}

async fn reap_with_timeout(child: &mut Child) -> TerminationResult {
    match time::timeout(Duration::from_secs(2), child.wait()).await {
        Ok(Ok(status)) => TerminationResult {
            exit_code: status.code(),
            error: None,
        },
        _ => unsafe_termination_result(),
    }
}

#[cfg(unix)]
fn configure_process_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.as_std_mut().process_group(0);
}

#[cfg(not(unix))]
fn configure_process_group(_command: &mut Command) {}

/// Signal the isolated process group led by `process_id`.
///
/// `force` selects KILL over TERM. One primitive serves both the async
/// per-operation path and the synchronous exit-teardown path so the escalation
/// semantics cannot drift between them.
#[cfg(unix)]
fn terminate_group(process_id: u32, force: bool) {
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    // Negative PID addresses the isolated process group created at spawn.
    unsafe {
        libc::kill(-(process_id as i32), signal);
    }
}

/// Windows has no Unix-style process groups in std; `taskkill /T` is the
/// platform process-tree primitive and is always forceful.
#[cfg(windows)]
fn terminate_group(process_id: u32, _force: bool) {
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &process_id.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(any(unix, windows)))]
fn terminate_group(_process_id: u32, _force: bool) {}

#[cfg(unix)]
fn group_is_alive(process_id: u32) -> bool {
    // Signal 0 performs permission/existence checking without delivery.
    unsafe { libc::kill(-(process_id as i32), 0) == 0 }
}

/// Without process groups there is no cheap liveness probe, so teardown relies
/// on the unconditional forceful terminate above rather than polling.
#[cfg(not(unix))]
fn group_is_alive(_process_id: u32) -> bool {
    false
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::operation::{OperationKind, OperationManager};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use uuid::Uuid;

    fn test_policy(inactivity: Duration, hard: Duration) -> OperationPolicy {
        OperationPolicy {
            inactivity_timeout: inactivity,
            hard_timeout: hard,
            cancel_grace: Duration::from_millis(50),
            cleanup_timeout: Duration::from_millis(100),
        }
    }

    fn shell(script: &str, policy: OperationPolicy) -> ProcessSpec {
        ProcessSpec::new("/bin/sh", policy).args(["-c", script])
    }

    #[tokio::test]
    async fn captures_success_and_nonzero_exit() {
        let output = run(
            shell(
                "printf 'hello'; printf 'warn' >&2",
                test_policy(Duration::from_secs(1), Duration::from_secs(2)),
            ),
            None,
        )
        .await
        .unwrap();
        assert_eq!(output.stdout, "hello");
        assert_eq!(output.stderr, "warn");

        let failure = run(
            shell(
                "printf 'bounded detail' >&2; exit 7",
                test_policy(Duration::from_secs(1), Duration::from_secs(2)),
            ),
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(failure.kind, ProcessFailureKind::Exit);
        assert_eq!(failure.output.unwrap().exit_code, Some(7));
    }

    #[tokio::test]
    async fn output_is_bounded_without_blocking_pipe_drain() {
        let output = run(
            shell(
                "yes 1234567890 | head -c 200000",
                test_policy(Duration::from_secs(1), Duration::from_secs(3)),
            )
            .output_limit_bytes(1024),
            None,
        )
        .await
        .unwrap();
        assert!(output.stdout.len() <= 1024);
        assert!(output.stdout_truncated);
    }

    #[tokio::test]
    async fn meaningful_output_refreshes_inactivity_deadline() {
        let progress_count = Arc::new(AtomicUsize::new(0));
        let count = progress_count.clone();
        let output = run(
            shell(
                "printf a; sleep .04; printf b; sleep .04; printf c",
                test_policy(Duration::from_millis(70), Duration::from_secs(1)),
            )
            .on_progress(Arc::new(move |_| {
                count.fetch_add(1, Ordering::Relaxed);
            })),
            None,
        )
        .await
        .unwrap();
        assert_eq!(output.stdout, "abc");
        assert!(progress_count.load(Ordering::Relaxed) >= 2);
    }

    #[tokio::test]
    async fn no_output_hits_inactivity_timeout_and_is_reaped() {
        let failure = run(
            shell(
                "sleep 5",
                test_policy(Duration::from_millis(50), Duration::from_secs(2)),
            ),
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(failure.kind, ProcessFailureKind::InactivityTimeout);
    }

    #[tokio::test]
    async fn endless_progress_hits_hard_timeout() {
        let failure = run(
            shell(
                "while :; do printf x; sleep .02; done",
                test_policy(Duration::from_millis(100), Duration::from_millis(120)),
            ),
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(failure.kind, ProcessFailureKind::HardTimeout);
    }

    /// Fault scenario: the user quits Exec while a managed operation still owns a
    /// TERM-ignoring child with its own descendant. Exit teardown runs on the
    /// event loop, so it must kill the whole group synchronously rather than
    /// relying on a cancellation token the async task may never observe.
    #[tokio::test]
    async fn exit_teardown_kills_registered_groups_without_async_progress() {
        let registry = ChildProcessRegistry::new();
        let pid_file = std::env::temp_dir().join(format!("exec-exit-{}.pid", Uuid::new_v4()));
        let script = format!(
            "trap '' TERM; (trap '' TERM; while :; do sleep 1; done) & echo $! > '{}'; while :; do sleep 1; done",
            pid_file.display()
        );
        // Deadlines far beyond the test window: if the group dies, exit teardown
        // is the only thing that could have killed it, never this operation's
        // own inactivity/hard supervision.
        let spec = shell(
            &script,
            test_policy(Duration::from_secs(120), Duration::from_secs(240)),
        )
        .registry(registry.clone());
        let run_task = tokio::spawn(run(spec, None));

        let descendant_id = loop {
            if let Some(id) = std::fs::read_to_string(&pid_file)
                .ok()
                .and_then(|text| text.trim().parse::<i32>().ok())
            {
                break id;
            }
            time::sleep(Duration::from_millis(20)).await;
        };
        assert_eq!(
            registry.tracked_count(),
            1,
            "child group was not registered"
        );

        // Synchronous, exactly like the RunEvent::Exit path.
        let terminated = registry.terminate_all(Duration::from_millis(100));
        assert_eq!(terminated, 1);

        // Assert death from teardown alone, before awaiting the operation task.
        let mut alive = true;
        for _ in 0..50 {
            if unsafe { libc::kill(descendant_id, 0) } != 0 {
                alive = false;
                break;
            }
            time::sleep(Duration::from_millis(20)).await;
        }
        let _ = std::fs::remove_file(&pid_file);
        assert!(
            !alive,
            "descendant process {descendant_id} survived exit teardown"
        );

        let _ = run_task.await.unwrap();
        assert_eq!(
            registry.tracked_count(),
            0,
            "terminal operation left a stale process group registered"
        );
    }

    #[tokio::test]
    async fn cancellation_terminates_term_ignoring_process_group() {
        let manager = Arc::new(OperationManager::default());
        let started = manager
            .start(OperationKind::CloneRepository, None, "starting", "Starting")
            .unwrap();
        let operation_id = started.snapshot.id.clone();
        let cancel_manager = manager.clone();
        tokio::spawn(async move {
            time::sleep(Duration::from_millis(60)).await;
            cancel_manager.request_cancel(&operation_id).unwrap();
        });
        let pid_file = std::env::temp_dir().join(format!("exec-child-{}.pid", Uuid::new_v4()));
        let script = format!(
            "trap '' TERM; (trap '' TERM; while :; do sleep 1; done) & echo $! > '{}'; while :; do sleep 1; done",
            pid_file.display()
        );
        let failure = run(
            shell(
                &script,
                test_policy(Duration::from_secs(1), Duration::from_secs(3)),
            ),
            Some(started.cancellation),
        )
        .await
        .unwrap_err();
        assert_eq!(failure.kind, ProcessFailureKind::Cancelled);

        let descendant_id = std::fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse::<i32>()
            .unwrap();
        let _ = std::fs::remove_file(pid_file);
        time::sleep(Duration::from_millis(50)).await;
        let alive = unsafe { libc::kill(descendant_id, 0) } == 0;
        assert!(
            !alive,
            "descendant process {descendant_id} survived cancellation"
        );
    }
}
