//! Minimal, application-independent durable fatal evidence primitives.
//!
//! This crate deliberately depends only on `std` and `serde`.
//! It must never acquire Tauri, SQLite, Tokio, or application state because it
//! is used while the application may already be panicking.

use std::cell::Cell;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::panic::PanicHookInfo;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const PANIC_TEXT_CAP: usize = 512;
const BACKTRACE_CAP: usize = 32 * 1024;
const SENTINEL_CAP: usize = 2 * 1024;
const CONTEXT_WRITE_INTERVAL: Duration = Duration::from_millis(200);
const CRASH_RETENTION_DAYS: u64 = 90;
const CRASH_RETENTION_COUNT: usize = 20;
const RUNTIME_RETENTION_COUNT: usize = 60;

thread_local! {
    // A panic hook can itself panic. This guard suppresses only recursive hook
    // entry on this thread and releases when the hook returns, so a caught
    // worker panic never disables later fatal evidence on another thread.
    static PANIC_HOOK_ACTIVE: Cell<bool> = const { Cell::new(false) };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreviousRunClassification {
    Graceful,
    SignalTerminated,
    PanicCorrelated,
    UnknownAbrupt,
}

/// One epoch-wide sequence source shared by normal and fatal writers.
///
/// The caller owns the `Arc` and passes clones to every writer in the process,
/// making gaps meaningful across the complete local incident timeline.
#[derive(Clone, Default)]
pub struct SequenceSource(Arc<AtomicU64>);

impl SequenceSource {
    /// Returns the next positive sequence for this process epoch.
    pub fn next(&self) -> u64 {
        self.0.fetch_add(1, Ordering::Relaxed) + 1
    }
}

/// Build fields required to join local evidence to a release artifact.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BuildIdentity {
    pub app_version: String,
    pub commit_sha: String,
    pub channel: String,
    pub os: String,
    pub os_version: String,
    pub arch: String,
}

impl BuildIdentity {
    /// Safe fallback used before application-owned build metadata is available.
    pub fn bootstrap(app_version: impl Into<String>, channel: impl Into<String>) -> Self {
        Self {
            app_version: app_version.into(),
            commit_sha: option_env!("EXEC_BUILD_COMMIT").unwrap_or("unknown").into(),
            channel: channel.into(),
            os: std::env::consts::OS.into(),
            os_version: "unknown".into(),
            arch: std::env::consts::ARCH.into(),
        }
    }
}

/// Identifiers that join a record to the owning OS process and crash report.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProcessIdentity {
    pub epoch: String,
    pub pid: u32,
    pub parent_pid: Option<u32>,
    pub started_at: String,
}

#[derive(Serialize)]
struct PanicRecord<'a> {
    schema_version: u8,
    kind: &'static str,
    sequence: u64,
    occurred_at_ms: u128,
    monotonic_ms: u128,
    primary_written: bool,
    build: &'a BuildIdentity,
    process: &'a ProcessIdentity,
    #[serde(skip_serializing_if = "Option::is_none")]
    executable_load_address: Option<&'a str>,
    panic_payload: Option<String>,
    location: Option<String>,
    backtrace: Option<String>,
    backtrace_capture_ms: Option<u128>,
}

#[derive(Serialize, Deserialize)]
struct RunningDocument {
    schema_version: u8,
    status: String,
    sequence: u64,
    build: BuildIdentity,
    process: ProcessIdentity,
    last_context: Option<String>,
    latest_context_at_ms: Option<u128>,
    dropped_since_last: u64,
}

#[derive(Serialize)]
struct PreviousRunRecord {
    schema_version: u8,
    kind: &'static str,
    sequence: u64,
    classification: &'static str,
    prior_epoch: Option<String>,
    prior_build: Option<BuildIdentity>,
    prior_process: Option<ProcessIdentity>,
    observed_at_ms: u128,
    signal: Option<String>,
}

/// Durable, self-contained fatal recorder.
///
/// It intentionally has no dependency on an application logger, an async
/// runtime, or application state. A failed write is always best effort and
/// must never turn one panic into another one.
pub struct FatalRecorder {
    root: Option<PathBuf>,
    build: BuildIdentity,
    process: ProcessIdentity,
    executable_load_address: Option<String>,
    sequence: SequenceSource,
    started: Instant,
    home: Option<String>,
    workspace_roots: RwLock<Vec<String>>,
}

impl FatalRecorder {
    pub fn bootstrap(
        build: BuildIdentity,
        process: ProcessIdentity,
        sequence: SequenceSource,
    ) -> Self {
        let root = diagnostic_root(&build.channel).and_then(initialize_diagnostic_root);
        Self {
            root,
            build,
            process,
            executable_load_address: current_executable_load_address(),
            sequence,
            started: Instant::now(),
            home: std::env::var("HOME").ok(),
            workspace_roots: RwLock::new(Vec::new()),
        }
    }

    pub fn sequence_source(&self) -> SequenceSource {
        self.sequence.clone()
    }

    /// Private directory for bounded non-fatal runtime event segments.
    /// Returning a path performs no IO and is therefore safe during app setup.
    pub fn event_directory(&self) -> Option<PathBuf> {
        self.root.as_ref().map(|root| root.join("events"))
    }

    /// The channel keeps development events separate from packaged evidence.
    pub fn build_channel(&self) -> &str {
        &self.build.channel
    }

    /// Adds stage-two workspace redaction once application-owned paths are
    /// available. The fatal path uses only `try_read`, so it never waits for
    /// this configuration lock while processing a panic.
    pub fn set_workspace_roots<I>(&self, roots: I)
    where
        I: IntoIterator<Item = PathBuf>,
    {
        let mut normalized = roots
            .into_iter()
            .filter_map(|root| root.to_str().map(str::to_owned))
            .filter(|root| !root.is_empty())
            .take(32)
            .collect::<Vec<_>>();
        normalized.sort_by_key(|root| std::cmp::Reverse(root.len()));
        normalized.dedup();
        if let Ok(mut configured) = self.workspace_roots.try_write() {
            *configured = normalized;
        }
    }

    /// Creates the per-run sentinel before the application starts accepting
    /// work. If the process terminates without `mark_graceful`, the next
    /// bootstrap can inspect this file as durable evidence of an abrupt run.
    pub fn begin_run(&self) -> RunSentinel {
        let path = self
            .root
            .as_ref()
            .map(|root| root.join("runtime/running.json"));
        let signal_marker_path = self
            .root
            .as_ref()
            .map(|root| root.join("runtime/signal-marker"));
        let retained_sentinel = path.as_deref().and_then(preserve_previous_sentinel);
        let retained_marker = signal_marker_path
            .as_deref()
            .and_then(preserve_previous_marker);
        if let (Some(root), Some(sentinel)) = (&self.root, retained_sentinel.as_deref()) {
            write_previous_run_record(
                root,
                sentinel,
                retained_marker.as_deref(),
                self.sequence.next(),
            );
        }
        if let Some(path) = &path {
            let sequence = self.sequence.next();
            let document = running_document(&self.build, &self.process, sequence, None, 0);
            let _ = replace_private_file(path, document.as_bytes());
        }
        RunSentinel {
            path,
            signal_marker_path,
            build: self.build.clone(),
            process: self.process.clone(),
            sequence: self.sequence.clone(),
        }
    }

    /// Writes a primary record synchronously before returning to the panic
    /// runtime. The record uses a deterministic file name so support can join
    /// it to a macOS .ips report by epoch, pid, and timestamp.
    pub fn record_panic(&self, info: &PanicHookInfo<'_>) {
        let entered = PANIC_HOOK_ACTIVE.with(|active| {
            if active.get() {
                false
            } else {
                active.set(true);
                true
            }
        });
        if !entered {
            return;
        }
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                PANIC_HOOK_ACTIVE.with(|active| active.set(false));
            }
        }
        let _reset = Reset;
        let Some(root) = &self.root else { return };
        let sequence = self.sequence.next();
        let timestamp_ms = unix_ms();
        let path = root.join("crashes").join(format!(
            "panic-{}-{}-{}.json",
            self.process.epoch, self.process.pid, sequence
        ));
        let workspace_roots = self.workspace_roots.try_read().ok();
        let roots = workspace_roots.as_deref().map(Vec::as_slice);
        let payload = panic_payload(info)
            .map(|value| redact(&value, self.home.as_deref(), roots, PANIC_TEXT_CAP));
        let location = info.location().map(|location| {
            format!(
                "{}:{}:{}",
                redact(location.file(), self.home.as_deref(), roots, PANIC_TEXT_CAP),
                location.line(),
                location.column()
            )
        });
        let mut record = PanicRecord {
            schema_version: 0,
            kind: "panic",
            sequence,
            occurred_at_ms: timestamp_ms,
            monotonic_ms: self.started.elapsed().as_millis(),
            primary_written: true,
            build: &self.build,
            process: &self.process,
            executable_load_address: self.executable_load_address.as_deref(),
            panic_payload: payload,
            location,
            backtrace: None,
            backtrace_capture_ms: None,
        };
        if let Ok(document) = serde_json::to_vec(&record) {
            if write_private_file(&path, &document).is_ok() {
                if let Some((backtrace, capture_ms)) = self.capture_backtrace() {
                    record.backtrace = Some(backtrace);
                    record.backtrace_capture_ms = Some(capture_ms);
                    if let Ok(enriched) = serde_json::to_vec(&record) {
                        let _ = replace_private_file(&path, &enriched);
                    }
                }
            }
        }
    }

    fn capture_backtrace(&self) -> Option<(String, u128)> {
        if std::env::var("EXEC_FATAL_BACKTRACE").as_deref() == Ok("0") {
            return None;
        }
        let capture_started = Instant::now();
        let backtrace = format!("{:#}", std::backtrace::Backtrace::force_capture());
        let elapsed_ms = capture_started.elapsed().as_millis();
        let workspace_roots = self.workspace_roots.try_read().ok();
        let capped = redact(
            &backtrace,
            self.home.as_deref(),
            workspace_roots.as_deref().map(Vec::as_slice),
            BACKTRACE_CAP,
        );
        Some((capped, elapsed_ms))
    }
}

/// Handle for the one boot sentinel owned by an application process.
///
/// Calling `mark_graceful` is idempotent so every exit path can safely attempt
/// cleanup after its owned child and operation teardown completes.
pub struct RunSentinel {
    path: Option<PathBuf>,
    signal_marker_path: Option<PathBuf>,
    build: BuildIdentity,
    process: ProcessIdentity,
    sequence: SequenceSource,
}

impl RunSentinel {
    pub fn mark_graceful(&self) {
        if let Some(path) = &self.path {
            let _ = fs::remove_file(path);
        }
        if let Some(path) = &self.signal_marker_path {
            let _ = fs::remove_file(path);
        }
    }

    /// Leaves a compact explicit reason when a bounded context-writer join
    /// cannot complete. The sentinel remains intentionally, but triage can
    /// distinguish this conservative classification from a suspected crash.
    pub fn record_shutdown_timeout(&self) {
        let Some(runtime) = self.path.as_deref().and_then(Path::parent) else {
            return;
        };
        let path = runtime.join(format!("shutdown-timeout-{}.json", self.process.epoch));
        let document = serde_json::json!({
            "schema_version": 0,
            "kind": "shutdown.timeout",
            "sequence": self.sequence.next(),
            "process_epoch": self.process.epoch,
            "reason_code": "context_writer_shutdown_timeout",
            "occurred_at_ms": unix_ms(),
        });
        if let Ok(bytes) = serde_json::to_vec(&document) {
            let _ = write_private_file(&path, &bytes);
        }
    }

    /// Starts the sole writer for optional last-known correlation context.
    /// Admission paths call `publish` without filesystem work and may drop a
    /// superseded snapshot under contention. At most five replacements occur
    /// per second, which is sufficient for incident reconstruction.
    pub fn start_context_writer(&self) -> SentinelContextWriter {
        SentinelContextWriter::start(
            self.path.clone(),
            self.build.clone(),
            self.process.clone(),
            self.sequence.clone(),
        )
    }

    /// Opens a marker owned only by the process signal handler.
    ///
    /// The caller deliberately takes the raw descriptor and keeps it open until
    /// process exit. The handler must only call `write(2)` with a fixed buffer.
    #[cfg(unix)]
    pub fn open_signal_marker(&self) -> Option<std::os::fd::RawFd> {
        use std::os::fd::IntoRawFd;
        let path = self.signal_marker_path.as_ref()?;
        let file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(path)
            .ok()?;
        Some(file.into_raw_fd())
    }

    #[cfg(test)]
    fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }
}

pub struct SentinelContextWriter {
    latest: Arc<Mutex<Option<String>>>,
    wake: SyncSender<()>,
    stopped: Arc<AtomicBool>,
    dropped: Arc<AtomicU64>,
    finished: Mutex<Option<mpsc::Receiver<()>>>,
}

impl SentinelContextWriter {
    fn start(
        path: Option<PathBuf>,
        build: BuildIdentity,
        process: ProcessIdentity,
        sequence: SequenceSource,
    ) -> Self {
        let latest = Arc::new(Mutex::new(None::<String>));
        let stopped = Arc::new(AtomicBool::new(false));
        let dropped = Arc::new(AtomicU64::new(0));
        let (wake, receiver) = mpsc::sync_channel(1);
        let (finished_sender, finished_receiver) = mpsc::channel();
        let worker_latest = latest.clone();
        let worker_stopped = stopped.clone();
        let worker_dropped = dropped.clone();
        thread::spawn(move || {
            struct Completion(mpsc::Sender<()>);
            impl Drop for Completion {
                fn drop(&mut self) {
                    let _ = self.0.send(());
                }
            }
            let _completion = Completion(finished_sender);
            let mut next_write_at = Instant::now();
            while !worker_stopped.load(Ordering::Acquire) {
                match receiver.recv_timeout(Duration::from_millis(200)) {
                    Ok(()) | Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => return,
                }
                if worker_stopped.load(Ordering::Acquire) {
                    return;
                }
                let now = Instant::now();
                if now < next_write_at {
                    match receiver.recv_timeout(next_write_at.duration_since(now)) {
                        Ok(()) | Err(RecvTimeoutError::Timeout) => continue,
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
                let next = match worker_latest.try_lock() {
                    Ok(mut latest) => latest.take(),
                    Err(_) => {
                        worker_dropped.fetch_add(1, Ordering::Relaxed);
                        None
                    }
                };
                let (Some(path), Some(context)) = (path.as_ref(), next) else {
                    continue;
                };
                let sequence = sequence.next();
                let dropped_since_last = worker_dropped.swap(0, Ordering::Relaxed);
                let document = running_document(
                    &build,
                    &process,
                    sequence,
                    Some(&context),
                    dropped_since_last,
                );
                let _ = replace_private_file(path, document.as_bytes());
                next_write_at = Instant::now() + CONTEXT_WRITE_INTERVAL;
            }
        });
        Self {
            latest,
            wake,
            stopped,
            dropped,
            finished: Mutex::new(Some(finished_receiver)),
        }
    }

    /// Attempts a non-blocking latest-value handoff.
    pub fn publish(&self, context: &str) {
        let Ok(mut latest) = self.latest.try_lock() else {
            self.dropped.fetch_add(1, Ordering::Relaxed);
            return;
        };
        *latest = Some(redact(context, None, None, PANIC_TEXT_CAP));
        drop(latest);
        match self.wake.try_send(()) {
            Ok(()) | Err(TrySendError::Full(())) => {}
            Err(TrySendError::Disconnected(())) => {}
        }
    }

    /// Stops the writer before graceful cleanup removes running.json.
    ///
    /// The bounded acknowledgement prevents an already-awake writer from
    /// recreating the sentinel after `mark_graceful`. If filesystem IO itself
    /// is stuck, callers retain the sentinel rather than claiming a clean exit.
    pub fn shutdown(&self) -> bool {
        self.stopped.store(true, Ordering::Release);
        let _ = self.wake.try_send(());
        let Ok(mut finished) = self.finished.lock() else {
            return false;
        };
        let Some(receiver) = finished.take() else {
            return true;
        };
        receiver.recv_timeout(Duration::from_secs(1)).is_ok()
    }
}

/// Classifies a retained prior-run artifact without treating a normal signal
/// termination as a crash. Callers surface only the actionable classes.
pub fn classify_previous_run(
    retained_sentinel: bool,
    signal: Option<&str>,
    correlated_crash: bool,
) -> PreviousRunClassification {
    if !retained_sentinel {
        PreviousRunClassification::Graceful
    } else if correlated_crash {
        PreviousRunClassification::PanicCorrelated
    } else if signal.is_some() {
        PreviousRunClassification::SignalTerminated
    } else {
        PreviousRunClassification::UnknownAbrupt
    }
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct DlInfo {
    dli_fname: *const std::ffi::c_char,
    dli_fbase: *mut std::ffi::c_void,
    dli_sname: *const std::ffi::c_char,
    dli_saddr: *mut std::ffi::c_void,
}

#[cfg(target_os = "macos")]
extern "C" {
    fn dladdr(addr: *const std::ffi::c_void, info: *mut DlInfo) -> std::ffi::c_int;
}

#[cfg(target_os = "macos")]
fn current_executable_load_address() -> Option<String> {
    let mut info = DlInfo {
        dli_fname: std::ptr::null(),
        dli_fbase: std::ptr::null_mut(),
        dli_sname: std::ptr::null(),
        dli_saddr: std::ptr::null_mut(),
    };
    // SAFETY: `current_executable_load_address` resides in the main binary image
    // and `info` points to valid stack storage for the duration of `dladdr`.
    let rc = unsafe {
        dladdr(
            current_executable_load_address as *const std::ffi::c_void,
            &mut info,
        )
    };
    if rc != 0 && !info.dli_fbase.is_null() {
        Some(format!("0x{:x}", info.dli_fbase as usize))
    } else {
        None
    }
}

#[cfg(not(target_os = "macos"))]
fn current_executable_load_address() -> Option<String> {
    None
}

fn diagnostic_root(channel: &str) -> Option<PathBuf> {
    let safe_channel = match channel {
        "development" | "packaged" | "test" => channel,
        _ => "unknown",
    };
    let app_id =
        if cfg!(debug_assertions) && std::env::var("EXEC_ISOLATED_QA").as_deref() == Ok("1") {
            "com.exec.app.qa"
        } else {
            "com.exec.app"
        };
    if let Ok(home) = std::env::var("HOME") {
        return Some(
            PathBuf::from(home)
                .join("Library/Application Support")
                .join(app_id)
                .join("diagnostics")
                .join(safe_channel),
        );
    }
    std::env::var_os("TMPDIR").map(|tmp| {
        PathBuf::from(tmp)
            .join(app_id)
            .join("diagnostics")
            .join(safe_channel)
    })
}

fn initialize_diagnostic_root(path: PathBuf) -> Option<PathBuf> {
    ensure_private_directory(&path)?;
    ensure_private_directory(&path.join("crashes"))?;
    ensure_private_directory(&path.join("runtime"))?;
    prune_stale_crash_temps(&path.join("crashes"));
    prune_crash_records(&path.join("crashes"));
    prune_runtime_records(&path.join("runtime"));
    Some(path)
}

fn prune_stale_crash_temps(directory: &Path) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with(".panic-") && name.ends_with(".tmp") {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn ensure_private_directory(path: &Path) -> Option<()> {
    fs::create_dir_all(path).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).ok()?;
    }
    Some(())
}

fn write_private_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file: File = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

fn replace_private_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let Some(parent) = path.parent() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "sentinel has no parent",
        ));
    };
    let temporary = parent.join(format!(
        ".{}.tmp",
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("running")
    ));
    let _ = fs::remove_file(&temporary);
    write_private_file(&temporary, bytes)?;
    fs::rename(&temporary, path)?;
    #[cfg(unix)]
    {
        File::open(parent)?.sync_all()?;
    }
    Ok(())
}

fn preserve_previous_sentinel(path: &Path) -> Option<PathBuf> {
    if !path.exists() {
        return None;
    }
    let previous = path.with_file_name(format!("retained-running-{}.json", unix_ms()));
    fs::rename(path, &previous).ok().map(|_| previous)
}

fn preserve_previous_marker(path: &Path) -> Option<PathBuf> {
    if !path.exists() {
        return None;
    }
    let previous = path.with_file_name(format!("previous-signal-{}.marker", unix_ms()));
    fs::rename(path, &previous).ok().map(|_| previous)
}

fn write_previous_run_record(root: &Path, sentinel: &Path, marker: Option<&Path>, sequence: u64) {
    let contents = fs::read_to_string(sentinel).unwrap_or_default();
    let prior = serde_json::from_str::<RunningDocument>(&contents).ok();
    let epoch = prior
        .as_ref()
        .map(|document| document.process.epoch.clone());
    let signal = marker.and_then(signal_from_marker);
    let correlated_crash = epoch
        .as_deref()
        .map(|epoch| {
            root.join("crashes")
                .read_dir()
                .ok()
                .into_iter()
                .flatten()
                .flatten()
                .any(|entry| entry.file_name().to_string_lossy().contains(epoch))
        })
        .unwrap_or(false);
    let classification = classify_previous_run(true, signal.as_deref(), correlated_crash);
    let document = PreviousRunRecord {
        schema_version: 0,
        kind: "previous_run.unclean",
        sequence,
        classification: match classification {
            PreviousRunClassification::Graceful => "graceful",
            PreviousRunClassification::SignalTerminated => "signal_terminated",
            PreviousRunClassification::PanicCorrelated => "panic_correlated",
            PreviousRunClassification::UnknownAbrupt => "unknown_abrupt",
        },
        prior_epoch: epoch.clone(),
        prior_build: prior.as_ref().map(|document| document.build.clone()),
        prior_process: prior.as_ref().map(|document| document.process.clone()),
        observed_at_ms: unix_ms(),
        signal,
    };
    let path = root.join("runtime").join(format!(
        "previous-run-{}-{}.json",
        epoch.unwrap_or_default(),
        unix_ms()
    ));
    if let Ok(document) = serde_json::to_vec(&document) {
        let _ = write_private_file(&path, &document);
    }
}

fn signal_from_marker(path: &Path) -> Option<String> {
    match fs::read(path).ok()?.as_slice() {
        b"SIGTERM\n" => Some("SIGTERM".into()),
        b"SIGINT\n" => Some("SIGINT".into()),
        _ => None,
    }
}

fn panic_payload(info: &PanicHookInfo<'_>) -> Option<String> {
    info.payload()
        .downcast_ref::<&str>()
        .map(|value| (*value).to_owned())
        .or_else(|| info.payload().downcast_ref::<String>().cloned())
}

fn redact(
    value: &str,
    home: Option<&str>,
    workspace_roots: Option<&[String]>,
    cap: usize,
) -> String {
    let mut out = value.to_owned();
    if let Some(roots) = workspace_roots {
        for root in roots {
            out = out.replace(root, "$WORKSPACE");
        }
    }
    if let Some(home) = home.filter(|home| !home.is_empty()) {
        out = out.replace(home, "~");
    }
    for marker in ["Bearer ", "Authorization:", "ghp_", "sk-"] {
        while let Some(index) = out.find(marker) {
            let after_marker = index + marker.len();
            let token_start = out[after_marker..]
                .find(|character: char| !character.is_whitespace())
                .map(|offset| after_marker + offset)
                .unwrap_or(out.len());
            let end = out[token_start..]
                .find(char::is_whitespace)
                .map(|offset| token_start + offset)
                .unwrap_or(out.len());
            out.replace_range(index..end, "[redacted]");
        }
    }
    redact_url_userinfo(&mut out);
    truncate_utf8_bytes(out, cap)
}

fn redact_url_userinfo(value: &mut String) {
    let mut cursor = 0;
    while let Some(protocol_offset) = value[cursor..].find("://") {
        let credentials_start = cursor + protocol_offset + 3;
        let tail = &value[credentials_start..];
        let Some(at_offset) = tail.find('@') else {
            return;
        };
        let at = credentials_start + at_offset;
        if tail[..at_offset].contains(char::is_whitespace) || tail[..at_offset].contains('/') {
            cursor = at + 1;
            continue;
        }
        value.replace_range(credentials_start..at + 1, "[redacted]@");
        cursor = credentials_start + "[redacted]@".len();
    }
}

fn truncate_utf8_bytes(mut value: String, cap: usize) -> String {
    if value.len() <= cap {
        return value;
    }
    let mut boundary = cap;
    while !value.is_char_boundary(boundary) {
        boundary -= 1;
    }
    value.truncate(boundary);
    value
}

fn running_document(
    build: &BuildIdentity,
    process: &ProcessIdentity,
    sequence: u64,
    context: Option<&str>,
    dropped_since_last: u64,
) -> String {
    let document = RunningDocument {
        schema_version: 0,
        status: "running".into(),
        sequence,
        build: build.clone(),
        process: process.clone(),
        last_context: context.map(str::to_owned),
        latest_context_at_ms: context.map(|_| unix_ms()),
        dropped_since_last,
    };
    let bytes = serde_json::to_vec(&document).unwrap_or_default();
    debug_assert!(bytes.len() <= SENTINEL_CAP);
    String::from_utf8(bytes).unwrap_or_default()
}

fn unix_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0)
}

fn prune_crash_records(directory: &Path) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    let now = SystemTime::now();
    let mut files = entries
        .flatten()
        .filter_map(|entry| {
            let metadata = entry.metadata().ok()?;
            let modified = metadata.modified().ok()?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let is_crash = name.starts_with("panic-") && name.ends_with(".json");
            if !is_crash {
                return None;
            }
            if now
                .duration_since(modified)
                .map(|age| age > Duration::from_secs(CRASH_RETENTION_DAYS * 24 * 60 * 60))
                .unwrap_or(false)
            {
                let _ = fs::remove_file(entry.path());
                return None;
            }
            Some((modified, entry.path()))
        })
        .collect::<Vec<_>>();
    files.sort_by_key(|(modified, _)| *modified);
    while files.len() > CRASH_RETENTION_COUNT {
        if let Some((_, path)) = files.first() {
            let _ = fs::remove_file(path);
        }
        files.remove(0);
    }
}

fn prune_runtime_records(directory: &Path) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    let now = SystemTime::now();
    let mut files = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let retained = name.starts_with("retained-running-")
                || name.starts_with("previous-signal-")
                || name.starts_with("previous-run-");
            if !retained {
                return None;
            }
            let metadata = entry.metadata().ok()?;
            let modified = metadata.modified().ok()?;
            if now
                .duration_since(modified)
                .map(|age| age > Duration::from_secs(CRASH_RETENTION_DAYS * 24 * 60 * 60))
                .unwrap_or(false)
            {
                let _ = fs::remove_file(entry.path());
                return None;
            }
            Some((modified, entry.path()))
        })
        .collect::<Vec<_>>();
    files.sort_by_key(|(modified, _)| *modified);
    while files.len() > RUNTIME_RETENTION_COUNT {
        if let Some((_, path)) = files.first() {
            let _ = fs::remove_file(path);
        }
        files.remove(0);
    }
}

#[cfg(test)]
mod nounwind_tests;
#[cfg(test)]
mod tests;
