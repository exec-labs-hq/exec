//! The sidecar bridge — spawns the TS core as a child process and translates
//! its NDJSON protocol into the app's existing event vocabulary.
//!
//! Why: the desktop shell already has a UI seam (ipc.rs events + the AppState
//! watch board); the real brain — the ONLY brain — lives in the TS repo root.
//! This file is the adapter between them, so neither side learns the other's
//! dialect. When spawning or handshaking fails ([`SidecarBridge::spawn`]
//! returns `Err`), the caller (`main.rs::boot_failed`) shows the error face —
//! the app boots either way.
//! How it fits: hotkey/UI intent → [`SidecarBridge`] methods → sidecar stdin;
//! sidecar stdout → reader thread → `ipc::emit_all` + `AppState` watch board.
//!
//! Plain English: this file starts a helper program (the TypeScript brain,
//! run with `tsx`), keeps two pipes to it — one to send short commands like
//! "the user tapped the talk key", one to receive its running commentary —
//! plus a third pipe whose chatter is copied into our log. One background
//! thread reads the commentary line by line and re-announces each line in the
//! words our windows already understand. A small shared notebook (behind a
//! lock) remembers which gesture opened the session, whether the user said
//! "not now", and whether they sent the work to the background. When the app
//! closes, we ask the helper to stop politely and, after two seconds, stop
//! it forcefully so no orphaned node process survives us.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
// Arc = shared ownership handle; Mutex = one-at-a-time lock around the shared
// notebook; OnceLock = a slot that can be written exactly once (the ready info).
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{oneshot, watch};

use crate::ipc::{
    emit_all, AgentToken, AgentTool, ApprovalNeeded, AudioLevel, ErrorEvent, Risk, SttText,
    TaskUpdated, ToolStatus, EV_AGENT_APPROVAL_NEEDED, EV_AGENT_TOKEN, EV_AGENT_TOOL,
    EV_AUDIO_LEVEL, EV_ERROR, EV_STATE_CHANGED, EV_STT_FINAL, EV_STT_PARTIAL, EV_TASK_UPDATED,
    EV_TTS_FLUSHED, EV_TTS_PLAYING,
};
use crate::state::{AppState, Mode, SessionState};

use super::protocol::host;
use super::protocol::*;

// --- tuning constants ----------------------------------------------------------

/// How long spawn() waits for the sidecar's `ready` line. Boot loads config,
/// keychain secrets, STT/TTS clients and the execd audio engine; 15 s is
/// generous headroom over the observed few-second boot, small enough that a
/// wedged boot still fails fast into the boot-error face. The one slow boot
/// step that does NOT count against this budget: the sidecar defers its
/// first-run perception-model download (~10.6 MB) until after `ready`
/// (src/sidecar/main.ts), so a fresh install on a slow network still
/// handshakes in seconds.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

/// Grace period between the polite `shutdown` message and a hard kill.
/// The sidecar's clean exit (stop voice, stop session) takes well under a
/// second; two seconds means "we tried" without hanging app quit.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);
/// Normal traffic is bounded independently from critical controls. A busy
/// agent can fill this lane without preventing interrupt/release/shutdown.
const NORMAL_QUEUE_CAPACITY: usize = 64;
const PRIORITY_QUEUE_CAPACITY: usize = 16;
/// A queued or actively-writing frame must make flush progress within this
/// window. The watchdog kills the process tree to unblock a wedged pipe.
const WRITER_STALL_TIMEOUT: Duration = Duration::from_secs(5);
const WRITER_WATCH_INTERVAL: Duration = Duration::from_millis(100);

/// Row-sized clip for tool summaries — the overlay row is the audience.
const SUMMARY_MAX_CHARS: usize = 120;
/// Expanded tool-result payload bound for the desktop Turn Log.
const TOOL_RESULT_MAX_CHARS: usize = 8_192;

// --- state mapping (pure functions, unit-tested below) ---------------------------

/// Map the sidecar's session state onto the app's existing FSM vocabulary.
///
/// The two vocabularies grew independently: the TS core distinguishes
/// "listening" (capturing) from "locked" (hands-free at rest), while the
/// app's FSM (`state.rs`) splits capture by gesture. Full table, one row per
/// ExecState:
///
/// | sidecar     | app              | why                                          |
/// |-------------|------------------|----------------------------------------------|
/// | `idle`      | `Idle`           | nothing happening on either side              |
/// | `listening` | `PttCapture`     | capture in progress; PTT is the default read  |
/// | `locked`    | `HandsfreeLocked`| hands-free lock at rest between turns         |
/// | `thinking`  | `Thinking`       | 1:1                                           |
/// | `narrating` | `Speaking`       | TTS out loud = the app's "speaking" face      |
/// | `acting`    | `Acting`         | 1:1                                           |
/// | `awaiting`  | `Acting`         | a permission gate pauses a TOOL step; the app |
/// |             |                  | has no dedicated state — the gate itself is   |
/// |             |                  | surfaced via `agent:approval_needed`          |
/// | `error`     | `Error`          | 1:1                                           |
///
/// Note `listening → PttCapture` even in a hands-free session: the pill's
/// capture face is the right visual either way, and [`Mode`] (tracked from
/// the opening gesture, broadcast alongside) tells the UI which flavor.
pub(crate) fn map_exec_state(v: ExecState) -> SessionState {
    match v {
        ExecState::Idle => SessionState::Idle,
        ExecState::Listening => SessionState::PttCapture,
        ExecState::Locked => SessionState::HandsfreeLocked,
        ExecState::Thinking => SessionState::Thinking,
        ExecState::Narrating => SessionState::Speaking,
        ExecState::Acting => SessionState::Acting,
        ExecState::Awaiting => SessionState::Acting,
        ExecState::Error => SessionState::Error,
    }
}

/// Overlay the bridge-local "user sent this to the background" flag (Flow D).
/// The TS core has no background concept — its pipeline just keeps running —
/// so while the flag is set every busy state broadcasts as `Background`
/// (overlay hidden, work continues). Three states always win through:
/// `Idle` means the backgrounded turn finished (the caller clears the flag),
/// an `Error` must never be hidden behind a silent Background face, and
/// `awaiting` (mapped to `Acting`) means a permission gate has the kernel
/// parked — masking it would leave the backgrounded task stalled forever
/// with no visible Deny/Allow prompt, so the pill must come back for it.
/// Takes the raw [`ExecState`] (not the mapped state) because `awaiting` and
/// `acting` both map to `Acting` and only the former may pierce the mask.
pub(crate) fn apply_background(exec_state: ExecState, backgrounded: bool) -> SessionState {
    let mapped = map_exec_state(exec_state);
    if backgrounded
        && exec_state != ExecState::Awaiting
        && !matches!(mapped, SessionState::Idle | SessionState::Error)
    {
        SessionState::Background
    } else {
        mapped
    }
}

/// Map the TS core's two-level risk string onto the UI's three-level enum.
/// The kernel only knows `"safe"` and `"destructive"` (permission_request
/// payload); `Medium` is therefore never produced. Anything unrecognized maps
/// to `High` on purpose: an unknown risk must require an explicit click,
/// never slip through as voice-approvable.
pub(crate) fn map_risk(risk: &str) -> Risk {
    match risk {
        "safe" => Risk::Low,
        _ => Risk::High, // "destructive" and anything unknown
    }
}

// --- ready info -------------------------------------------------------------------

/// What the sidecar's `ready` line reported; pinned for the app's lifetime.
/// main.rs's boot task logs every field at startup; a later phase can use
/// `voice_ok`/`engine_ok` to grey out degraded features in the console.
#[derive(Debug, Clone)]
pub struct ReadyInfo {
    /// VoxSession's id; stamped on every `agent:token`/`agent:tool` emit and
    /// broadcast as `AppState::session_id` — the UI filters on it.
    pub session_id: String,
    /// false = STT/TTS degraded to no-ops (missing API keys); typing works.
    pub voice_ok: bool,
    /// false = the execd audio engine failed to spawn; no mic, no playback.
    pub engine_ok: bool,
    /// Resolved brain name (e.g. "claude").
    pub brain: String,
    /// Resolved model id the brain runs.
    pub model: String,
}

// --- shared core -------------------------------------------------------------------

/// Bridge-local mutable state, behind one lock. Never held across an
/// `await` (an old async-Rust footgun: holding a plain lock while pausing a
/// task can deadlock). One deliberate widening of that discipline: state
/// broadcasts that DEPEND on these flags happen
/// while the lock is held (apply_snapshot, background_current, wake_tap), so
/// a flag flip and its broadcast are atomic — otherwise a turn-final Idle
/// snapshot could interleave between `background_current`'s busy-check and
/// its flag-set and strand a stale `backgrounded=true` that masks the entire
/// NEXT session invisible. Broadcasting is synchronous and lock-free, so no
/// deadlock is possible.
#[derive(Default)]
struct Inner {
    /// Which gesture opened the current session; drives `AppState::mode`
    /// (locked-origin = HandsFree, else PushToTalk). Cleared at idle.
    mode: Option<Mode>,
    /// Flow D flag: broadcast Background instead of busy states while set.
    backgrounded: bool,
    /// The last UN-masked state a snapshot mapped to. Lets a summon during
    /// Flow D restore the true face (see [`SidecarBridge::wake_tap`]) instead
    /// of guessing; `None` only before the first snapshot arrived.
    last_unmasked: Option<SessionState>,
    /// "Not now": wake gestures are dropped until this instant passes.
    snoozed_until: Option<Instant>,
    /// Chat tab selected by the console. Used only to decide whether a completed
    /// reply needs a background activity indicator.
    focused_session_id: Option<String>,
    /// Set by shutdown(); tells the reader thread that EOF is expected so it
    /// must not broadcast the 'sidecar exited' error.
    shutting_down: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WriteAcceptance {
    Accepted,
    Coalesced,
    Rejected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum CoalescedKey {
    FocusSession,
    ModelProfile,
    Practice,
}

#[derive(Debug)]
struct OutboundFrame {
    line: String,
    label: &'static str,
}

#[derive(Default)]
struct WriterState {
    priority: VecDeque<OutboundFrame>,
    normal: VecDeque<OutboundFrame>,
    coalesced: HashMap<CoalescedKey, OutboundFrame>,
    closing: bool,
    closed: bool,
}

impl WriterState {
    fn depth(&self) -> usize {
        self.priority.len() + self.normal.len() + self.coalesced.len()
    }

    fn pop_next(&mut self) -> Option<OutboundFrame> {
        self.priority
            .pop_front()
            .or_else(|| self.normal.pop_front())
            .or_else(|| {
                self.coalesced
                    .keys()
                    .next()
                    .copied()
                    .and_then(|key| self.coalesced.remove(&key))
            })
    }
}

#[derive(Debug)]
struct WriterHealth {
    last_flush: Instant,
    write_started: Option<Instant>,
    rejected: u64,
    queue_depth: usize,
    max_queue_depth: usize,
    unhealthy: bool,
    watchdog_fired: bool,
}

impl Default for WriterHealth {
    fn default() -> Self {
        Self {
            last_flush: Instant::now(),
            write_started: None,
            rejected: 0,
            queue_depth: 0,
            max_queue_depth: 0,
            unhealthy: false,
            watchdog_fired: false,
        }
    }
}

/// Bounded, non-blocking producer side for the sidecar pipe. Only the writer
/// thread owns ChildStdin; callers hold this queue lock for microseconds and
/// never across OS I/O.
struct SidecarWriter {
    queue: Arc<(Mutex<WriterState>, Condvar)>,
    health: Arc<Mutex<WriterHealth>>,
    normal_capacity: usize,
    priority_capacity: usize,
}

impl SidecarWriter {
    fn spawn(stdin: ChildStdin) -> Arc<Self> {
        let writer = Arc::new(Self {
            queue: Arc::new((Mutex::new(WriterState::default()), Condvar::new())),
            health: Arc::new(Mutex::new(WriterHealth::default())),
            normal_capacity: NORMAL_QUEUE_CAPACITY,
            priority_capacity: PRIORITY_QUEUE_CAPACITY,
        });
        let queue = writer.queue.clone();
        let health = writer.health.clone();
        std::thread::Builder::new()
            .name("sidecar-stdin-writer".into())
            .spawn(move || writer_main(stdin, &queue, &health))
            .expect("sidecar writer thread starts");
        writer
    }

    fn frame(msg: &HostToSidecar) -> OutboundFrame {
        OutboundFrame {
            line: encode_host_msg(msg),
            label: msg.safe_label(),
        }
    }

    fn priority(&self, msg: &HostToSidecar) -> WriteAcceptance {
        let (lock, wake) = &*self.queue;
        let mut queue = lock.lock().unwrap();
        if queue.closing || queue.closed || queue.priority.len() >= self.priority_capacity {
            self.reject();
            return WriteAcceptance::Rejected;
        }
        queue.priority.push_back(Self::frame(msg));
        self.record_depth(queue.depth());
        wake.notify_one();
        WriteAcceptance::Accepted
    }

    fn normal(&self, msg: &HostToSidecar) -> WriteAcceptance {
        let (lock, wake) = &*self.queue;
        let mut queue = lock.lock().unwrap();
        if queue.closing || queue.closed || queue.normal.len() >= self.normal_capacity {
            self.reject();
            return WriteAcceptance::Rejected;
        }
        queue.normal.push_back(Self::frame(msg));
        self.record_depth(queue.depth());
        let depth = queue.normal.len();
        wake.notify_one();
        drop(queue);
        if matches!(depth, 32 | 48 | 64) {
            eprintln!(
                "[sidecar] normal writer queue at {depth}/{}",
                self.normal_capacity
            );
        }
        WriteAcceptance::Accepted
    }

    fn coalesced(&self, key: CoalescedKey, msg: &HostToSidecar) -> WriteAcceptance {
        let (lock, wake) = &*self.queue;
        let mut queue = lock.lock().unwrap();
        if queue.closing || queue.closed {
            self.reject();
            return WriteAcceptance::Rejected;
        }
        let replaced = queue.coalesced.insert(key, Self::frame(msg)).is_some();
        self.record_depth(queue.depth());
        wake.notify_one();
        if replaced {
            WriteAcceptance::Coalesced
        } else {
            WriteAcceptance::Accepted
        }
    }

    fn record_depth(&self, depth: usize) {
        let mut health = self.health.lock().unwrap();
        health.queue_depth = depth;
        health.max_queue_depth = health.max_queue_depth.max(depth);
    }

    fn reject(&self) {
        let mut health = self.health.lock().unwrap();
        health.rejected = health.rejected.saturating_add(1);
        health.unhealthy = true;
    }

    fn begin_close(&self) {
        let (lock, wake) = &*self.queue;
        lock.lock().unwrap().closing = true;
        wake.notify_one();
    }

    fn wait_closed(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let (lock, wake) = &*self.queue;
        let mut queue = lock.lock().unwrap();
        while !queue.closed {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return false;
            }
            let (next, result) = wake.wait_timeout(queue, remaining).unwrap();
            queue = next;
            if result.timed_out() && !queue.closed {
                return false;
            }
        }
        true
    }

    fn stalled(&self, now: Instant, timeout: Duration) -> bool {
        let health = self.health.lock().unwrap();
        if health
            .write_started
            .is_some_and(|at| now.duration_since(at) >= timeout)
        {
            return true;
        }
        let last_flush = health.last_flush;
        drop(health);
        let queue = self.queue.0.lock().unwrap();
        let has_queued =
            !queue.priority.is_empty() || !queue.normal.is_empty() || !queue.coalesced.is_empty();
        has_queued && now.duration_since(last_flush) >= timeout
    }
}

fn writer_main<W: Write>(
    mut stdin: W,
    queue: &Arc<(Mutex<WriterState>, Condvar)>,
    health: &Arc<Mutex<WriterHealth>>,
) {
    loop {
        let (frame, queue_depth) = {
            let (lock, wake) = &**queue;
            let mut state = lock.lock().unwrap();
            while state.priority.is_empty()
                && state.normal.is_empty()
                && state.coalesced.is_empty()
                && !state.closing
            {
                state = wake.wait(state).unwrap();
            }
            let frame = state.pop_next();
            if frame.is_none() && state.closing {
                state.closed = true;
                wake.notify_all();
                return;
            }
            let depth = state.depth();
            (frame, depth)
        };
        let Some(frame) = frame else { continue };
        {
            let mut status = health.lock().unwrap();
            status.queue_depth = queue_depth;
            status.write_started = Some(Instant::now());
        }
        let result = stdin
            .write_all(frame.line.as_bytes())
            .and_then(|()| stdin.flush());
        let mut status = health.lock().unwrap();
        status.write_started = None;
        if let Err(error) = result {
            status.unhealthy = true;
            eprintln!(
                "[sidecar] writer failed ({error}); dropping {}",
                frame.label
            );
            drop(status);
            let (lock, wake) = &**queue;
            let mut state = lock.lock().unwrap();
            state.priority.clear();
            state.normal.clear();
            state.coalesced.clear();
            state.closed = true;
            state.closing = true;
            wake.notify_all();
            return;
        }
        status.last_flush = Instant::now();
    }
}

/// Everything the command surface, the reader thread, and Drop all need.
/// Lives in an `Arc` (a shared handle) because the reader thread outlives
/// any single method call.
struct Shared {
    /// For `ipc::emit_all` — the one way UI-bound events leave the bridge.
    app: AppHandle,
    /// The state board every window pump subscribes to. The bridge is the
    /// ONE emitter of `state:changed` in the app — main.rs only moves
    /// windows in response, never re-emits.
    state_tx: watch::Sender<AppState>,
    /// Bounded producer queues feeding the sole ChildStdin owner.
    writer: Arc<SidecarWriter>,
    /// The child process handle, kept so shutdown/Drop can kill it.
    child: Mutex<Option<Child>>,
    /// Filled by the reader thread just before it signals `ready`.
    ready: OnceLock<ReadyInfo>,
    /// Bridge-local flags (see [`Inner`]).
    inner: Mutex<Inner>,
}

impl Shared {
    fn write_priority(&self, msg: &HostToSidecar) -> WriteAcceptance {
        self.writer.priority(msg)
    }

    fn write_normal(&self, msg: &HostToSidecar) -> WriteAcceptance {
        self.writer.normal(msg)
    }

    fn write_coalesced(&self, key: CoalescedKey, msg: &HostToSidecar) -> WriteAcceptance {
        self.writer.coalesced(key, msg)
    }

    /// The ONE place the bridge changes broadcast state: update the watch
    /// board and mirror to every window as `state:changed`. No-change calls
    /// are swallowed so the per-keystroke snapshot stream doesn't spam
    /// identical transitions.
    fn broadcast(&self, state: SessionState, mode: Option<Mode>, session_id: Option<String>) {
        let unchanged = {
            let cur = self.state_tx.borrow();
            cur.state == state && cur.mode == mode && cur.session_id == session_id
        };
        if unchanged {
            return;
        }
        let snap = AppState {
            state,
            mode,
            session_id,
        };
        self.state_tx.send_replace(snap.clone());
        emit_all(&self.app, EV_STATE_CHANGED, snap);
    }

    /// True while a "not now" snooze is active (logs the drop); an expired
    /// snooze is forgotten on the way through. Both wake entry points
    /// (`wake_tap`, `lock_handsfree`) must check it.
    fn snoozed(&self, action: &str) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if let Some(until) = inner.snoozed_until {
            if Instant::now() < until {
                let left = until.saturating_duration_since(Instant::now()).as_secs();
                eprintln!("[sidecar] {action} ignored: snoozed for another {left}s");
                return true;
            }
            inner.snoozed_until = None; // snooze expired; forget it
        }
        false
    }
}

// --- the bridge (public surface) ---------------------------------------------------

/// One live sidecar process plus its reader thread. Construct with
/// [`SidecarBridge::spawn`]; drop (or call [`SidecarBridge::shutdown`]) to
/// stop the child. Not `Clone` on purpose — single owner, so Drop's
/// kill-the-child semantics are unambiguous.
pub struct SidecarBridge {
    shared: Arc<Shared>,
}

impl SidecarBridge {
    /// Spawn the TS core and complete the hello/ready handshake.
    ///
    /// Resolution order for the TS core package (`voxy`): `EXEC_TS_ROOT` env var
    /// wins; otherwise walk up from the executable's directory, then from the
    /// cwd, and at each ancestor check both that dir AND its `packages/core`
    /// subdir for a `package.json` whose `"name"` is `"exec-core"`. In dev the cwd is
    /// `apps/desktop/src-tauri`, so the walk climbs to the repo root and finds
    /// it at `packages/core` (monorepo layout — see docs/ARCHITECTURE.md).
    /// The child runs `<root>/node_modules/.bin/tsx src/sidecar/main.ts` with
    /// cwd `<root>`; `EXEC_ENGINE_PATH` is filled in (if unset, pointing at
    /// `<root>/../engine/target/release/execd`) so the core finds the engine.
    ///
    /// `Err` means "no sidecar": spawn failed, the handshake timed out
    /// (15 s), the sidecar sent `fatal`, or the protocol versions disagree.
    /// The caller (main.rs's boot task) shows the boot-error face with the
    /// exact message — that wiring is deliberately NOT here.
    pub async fn spawn(app: AppHandle) -> Result<SidecarBridge, String> {
        let root = resolve_vox_root()?;
        let tsx = root.join("node_modules/.bin/tsx");
        let mut cmd = Command::new(&tsx);
        cmd.arg("src/sidecar/main.ts")
            .current_dir(&root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped()) // protocol ONLY (per the sidecar contract)
            .stderr(Stdio::piped()); // diagnostics; forwarded to our log below
                                     // Point the TS core at the prebuilt audio engine unless the user
                                     // already chose one; without this a packaged app would miss the
                                     // dev-tree binary and boot with engine_ok=false.
        if std::env::var_os("EXEC_ENGINE_PATH").is_none() {
            // `root` is the core package (packages/core); execd is its SIBLING
            // package at ../engine in the monorepo (docs/ARCHITECTURE.md).
            let execd = root.join("../engine/target/release/execd");
            if execd.is_file() {
                cmd.env("EXEC_ENGINE_PATH", &execd);
            }
        }
        // Give the sidecar its own process group: `tsx` is a thin wrapper that
        // spawns the real `node` interpreter as a separate child, so the
        // SIGKILL backstop must reach the whole tree (wrapper + node + node's
        // execd) via killpg - killing only the wrapper would leave a headless
        // node running forever, holding the microphone (kill_sidecar_tree).
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0); // 0 = new group whose id is the child's pid
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn sidecar '{}': {e}", tsx.display()))?;

        // The three pipes. .take() moves each out of the Child so the reader
        // thread, the stderr thread, and the command surface own one each.
        let stdout = child.stdout.take().expect("stdout was piped");
        let stderr = child.stderr.take().expect("stderr was piped");
        let mut stdin = child.stdin.take().expect("stdin was piped");

        // Handshake, host half: hello goes out before we wait for anything —
        // the sidecar blocks on it before answering ready.
        let hello = encode_host_msg(&host::hello(PROTOCOL_VERSION));
        stdin
            .write_all(hello.as_bytes())
            .and_then(|()| stdin.flush())
            .map_err(|e| {
                kill_sidecar_tree(&mut child);
                format!("failed to send hello to sidecar: {e}")
            })?;

        let writer = SidecarWriter::spawn(stdin);
        let shared = Arc::new(Shared {
            app,
            state_tx: watch::Sender::new(AppState::idle()),
            writer,
            child: Mutex::new(Some(child)),
            ready: OnceLock::new(),
            inner: Mutex::new(Inner::default()),
        });

        // A blocked pipe write cannot observe its own timeout. This independent
        // watchdog tears down the process tree, which unblocks the sole writer
        // and lets the normal reader EOF path publish terminal service health.
        {
            let shared = Arc::downgrade(&shared);
            std::thread::Builder::new()
                .name("sidecar-writer-watchdog".into())
                .spawn(move || loop {
                    std::thread::sleep(WRITER_WATCH_INTERVAL);
                    let Some(shared) = shared.upgrade() else { return };
                    if shared.inner.lock().unwrap().shutting_down { return }
                    if !shared.writer.stalled(Instant::now(), WRITER_STALL_TIMEOUT) { continue }
                    {
                        let mut health = shared.writer.health.lock().unwrap();
                        if health.watchdog_fired { return }
                        health.unhealthy = true;
                        health.watchdog_fired = true;
                    }
                    eprintln!("[sidecar] writer made no progress for {WRITER_STALL_TIMEOUT:?}; terminating sidecar");
                    // The host owns bounded recovery. Do not publish an
                    // end-user health failure until that recovery is exhausted.
                    emit_core_runtime_failure(&shared.app);
                    if let Some(mut child) = shared.child.lock().unwrap().take() {
                        kill_sidecar_tree(&mut child);
                    }
                    return;
                })
                .expect("sidecar writer watchdog starts");
        }

        // Forward sidecar diagnostics into our log, line by line, until EOF.
        // Plain std thread: it spends its life blocked on a pipe read.
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines() {
                match line {
                    Ok(l) => eprintln!("[sidecar] {l}"),
                    Err(_) => break, // pipe gone; the reader thread owns exit handling
                }
            }
        });

        // The reader thread: parses every stdout line and maps it to events.
        // It signals handshake completion through a one-shot mailbox.
        let (ready_tx, ready_rx) = oneshot::channel::<Result<(), String>>();
        {
            let shared = shared.clone();
            std::thread::spawn(move || reader_main(&shared, stdout, ready_tx));
        }

        // Handshake, waiting half: ready within 15 s or we kill and bail so
        // the caller can show the boot-error face.
        let verdict = tokio::time::timeout(HANDSHAKE_TIMEOUT, ready_rx).await;
        let failure = match verdict {
            Ok(Ok(Ok(()))) => None,
            Ok(Ok(Err(msg))) => Some(msg), // sidecar said fatal / version mismatch
            Ok(Err(_)) => Some("sidecar closed before completing the handshake".to_string()),
            Err(_) => Some(format!(
                "sidecar handshake timed out after {}s",
                HANDSHAKE_TIMEOUT.as_secs()
            )),
        };
        if let Some(msg) = failure {
            // Mark expected-exit BEFORE killing so the reader thread's EOF
            // stays silent (no spurious 'sidecar exited' during a failed boot).
            shared.inner.lock().unwrap().shutting_down = true;
            if let Some(mut c) = shared.child.lock().unwrap().take() {
                kill_sidecar_tree(&mut c);
            }
            return Err(msg);
        }
        Ok(SidecarBridge { shared })
    }

    // --- read accessors ------------------------------------------------------

    /// Subscribe to the bridge's state board; main.rs points the window pump
    /// at this while the sidecar is live.
    pub fn state_rx(&self) -> watch::Receiver<AppState> {
        self.shared.state_tx.subscribe()
    }

    pub fn update_auth(&self, token: String, expires_at: i64, generation: u64) {
        self.shared
            .write_priority(&host::auth_session(token, expires_at, generation));
    }

    pub fn clear_auth(&self) {
        self.shared.write_priority(&host::auth_cleared());
    }

    /// What the sidecar reported at boot (session id, degradation flags,
    /// brain/model). Always available: spawn() only returns after `ready`.
    pub fn transport_healthy(&self) -> bool {
        !self.shared.writer.health.lock().unwrap().unhealthy
    }

    pub fn ready_info(&self) -> ReadyInfo {
        self.shared
            .ready
            .get()
            .cloned()
            .expect("ready info is set before spawn() returns")
    }

    // --- command surface (the §9 intents, one method per intent) --------------
    // All async so tauri command handlers and spawned tasks can call them
    // uniformly; the bodies are short synchronous pipe writes plus flag
    // flips, so none of them actually blocks the runtime.

    /// Legacy PTT toggle used by tray/UI buttons: first call opens the mic,
    /// second call sends the turn. Physical right Option uses explicit
    /// `ptt_start` / `ptt_stop` instead.
    ///
    /// One subtlety: a tap while a turn is BACKGROUNDED (Flow D)
    /// un-backgrounds it instead of forwarding `talk_key`. The sidecar has
    /// exactly ONE VoxSession, so `talk_key` while it is busy is a barge-in
    /// (dialogue.ts `onTalkKey`) — it would abort the very turn the user
    /// backgrounded to preserve. The closest safe meaning of "summon" here
    /// is "bring the backgrounded work back on screen".
    pub async fn wake_tap(&self) -> WriteAcceptance {
        if self.shared.snoozed("wake_tap") {
            return WriteAcceptance::Accepted;
        }
        {
            let mut inner = self.shared.inner.lock().unwrap();
            if inner.backgrounded {
                inner.backgrounded = false;
                let state = inner.last_unmasked.unwrap_or(SessionState::Idle);
                let (mode, sid) = {
                    let cur = self.shared.state_tx.borrow();
                    (cur.mode, cur.session_id.clone())
                };
                // Broadcast under the lock: atomic with the flag flip (see
                // the Inner doc) so a concurrent snapshot can't interleave.
                self.shared.broadcast(state, mode, sid);
                return WriteAcceptance::Accepted;
            }
            // First gesture of a session decides the broadcast Mode; a tap
            // during an already-locked session must not demote it.
            if inner.mode.is_none() {
                inner.mode = Some(Mode::PushToTalk);
            }
        }
        self.shared.write_normal(&host::talk_key())
    }

    /// Physical push-to-talk down: open capture immediately. Unlike the old
    /// toggle path, this never waits for a second tap to know intent.
    pub async fn ptt_start(&self) -> WriteAcceptance {
        if self.shared.snoozed("ptt_start") {
            return WriteAcceptance::Accepted;
        }
        {
            let mut inner = self.shared.inner.lock().unwrap();
            if inner.backgrounded {
                inner.backgrounded = false;
            }
            inner.mode = Some(Mode::PushToTalk);
        }
        self.shared.write_normal(&host::ptt_start())
    }

    /// Physical push-to-talk up: finalize the capture and dispatch the turn.
    pub async fn ptt_stop(&self) -> WriteAcceptance {
        self.shared.write_priority(&host::ptt_stop())
    }

    /// Toggle practice mode: while on, the sidecar captures + runs the FSM but
    /// never dispatches the agent turn (no LLM/TTS/tools). The host sets this
    /// per-gesture from onboarding visibility so the wizard's tutorials teach
    /// the gesture without the agent responding in the background.
    pub async fn set_practice(&self, on: bool) -> WriteAcceptance {
        self.shared
            .write_coalesced(CoalescedKey::Practice, &host::set_practice(on))
    }

    /// Wipe the session clean (context, transcript, history). Sent when
    /// onboarding finishes so the practice exchange never bleeds into the real
    /// Live session.
    pub async fn reset_session(&self) -> WriteAcceptance {
        self.shared.write_priority(&host::reset_session())
    }

    /// Enter hands-free lock (right Option + right Command / tray item). Marks the session
    /// locked-origin so snapshots broadcast `Mode::HandsFree`. Snooze-gated
    /// like `wake_tap`.
    pub async fn lock_handsfree(&self) -> WriteAcceptance {
        if self.shared.snoozed("lock_handsfree") {
            return WriteAcceptance::Accepted;
        }
        {
            let mut inner = self.shared.inner.lock().unwrap();
            inner.mode = Some(Mode::HandsFree);
            // Clear the Flow D mask, exactly as wake_tap does: locking into
            // hands-free during a backgrounded turn is a summon back on screen.
            // Without this every following snapshot would stay masked to
            // Background and the pill would never reappear — a locked session
            // with a hot mic and zero visible UI.
            inner.backgrounded = false;
        }
        self.shared.write_normal(&host::lock_start())
    }

    pub async fn open_core_session(
        &self,
        session_id: String,
        cwd: String,
        title: Option<String>,
    ) -> WriteAcceptance {
        self.shared
            .write_normal(&host::open_session(session_id, cwd, title))
    }

    pub async fn focus_core_session(&self, session_id: String) -> WriteAcceptance {
        self.shared.inner.lock().unwrap().focused_session_id = Some(session_id.clone());
        self.shared
            .write_coalesced(CoalescedKey::FocusSession, &host::focus_session(session_id))
    }

    pub async fn close_core_session(&self, session_id: String) -> WriteAcceptance {
        let mut inner = self.shared.inner.lock().unwrap();
        if inner.focused_session_id.as_deref() == Some(session_id.as_str()) {
            inner.focused_session_id = None;
        }
        drop(inner);
        self.shared.write_priority(&host::close_session(session_id))
    }

    pub async fn release_core_voice(&self) -> WriteAcceptance {
        self.shared.write_priority(&host::release_voice())
    }

    /// Typed input from the console composer, routed to its chat-tab session.
    pub async fn send_text(&self, session_id: String, text: String) -> WriteAcceptance {
        self.shared
            .write_normal(&host::send_text(Some(session_id), text))
    }

    /// Select a provider-compatible brain model tier for subsequent turns.
    pub async fn set_model_profile(&self, profile: String) -> WriteAcceptance {
        self.shared.write_coalesced(
            CoalescedKey::ModelProfile,
            &host::set_model_profile(profile),
        )
    }

    /// Exec Console Memory search. This deliberately avoids `send_text`: memory UI
    /// requests are maintenance traffic, not user turns.
    pub async fn memory_search(&self, query: String, kind: Option<String>) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_search(query, kind))
    }

    /// Exec Console Memory full-node lookup by id.
    pub async fn memory_get(&self, id: String) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_get(id))
    }

    /// Exec Console Memory full-node list for management views.
    pub async fn memory_list(
        &self,
        filters: Option<serde_json::Value>,
        limit: Option<u32>,
        cursor: Option<String>,
    ) -> WriteAcceptance {
        self.shared
            .write_normal(&host::memory_list(filters, limit, cursor))
    }

    /// Exec Console Memory create. Results are emitted back as `memory:item`.
    pub async fn memory_create(
        &self,
        node: serde_json::Value,
        edges: Vec<serde_json::Value>,
    ) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_create(node, edges))
    }

    /// Exec Console Memory patch. Results are emitted back as `memory:item`.
    pub async fn memory_update(&self, id: String, patch: serde_json::Value) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_update(id, patch))
    }

    /// Exec Console Memory delete-by-id. Results are emitted back as `memory:changed`.
    pub async fn memory_delete(&self, id: String) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_delete(id))
    }

    /// Exec Console Memory pin toggle. Results are emitted back as `memory:item`.
    pub async fn memory_pin(&self, id: String, pinned: bool) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_pin(id, pinned))
    }

    /// Exec Console Memory forget-by-id. Results are emitted back as `memory:changed`.
    pub async fn memory_forget(&self, id: String) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_forget(id))
    }

    /// Exec Console Memory resource stats. Results are emitted back as `memory:stats`.
    pub async fn memory_get_stats(&self) -> WriteAcceptance {
        self.shared.write_normal(&host::memory_get_stats())
    }

    /// Abort whatever is in flight: the sidecar's `interrupt` stops the
    /// turn, cancels speech, and denies any open permission gate.
    pub async fn cancel(&self) -> WriteAcceptance {
        self.shared.write_priority(&host::interrupt())
    }

    /// Answer the pending approval gate. Boolean-only by design: the TS core
    /// holds at most ONE gate at a time, so there is no id to route by; the
    /// `id` shown in `agent:approval_needed` is display/dedupe-only.
    pub async fn approve(&self, approved: bool) -> WriteAcceptance {
        self.shared.write_priority(&host::permission(approved))
    }

    /// Dismiss the session (right Option tap while locked / pill ✕). Chosen
    /// semantics: `interrupt` (abort turn + speech + deny gates) then
    /// `lock_stop` (drop hands-free), after which the sidecar parks at idle
    /// — "tear everything down, back to warm idle". The TS core keeps its
    /// session object alive (its transcript survives); only activity stops.
    pub async fn end_session(&self) -> WriteAcceptance {
        {
            let mut inner = self.shared.inner.lock().unwrap();
            inner.mode = None;
            inner.backgrounded = false;
        }
        let interrupt = self.shared.write_priority(&host::interrupt());
        let lock_stop = self.shared.write_priority(&host::lock_stop());
        // No local broadcast: the sidecar's idle snapshot lands within
        // milliseconds and snapshots are the single source of board truth.
        if interrupt == WriteAcceptance::Rejected || lock_stop == WriteAcceptance::Rejected {
            WriteAcceptance::Rejected
        } else {
            WriteAcceptance::Accepted
        }
    }

    /// Flow D: bridge-local only. The TS core has no background notion and
    /// KEEPS WORKING exactly as before — we merely flip the broadcast to
    /// `Background` so the pill hides while the turn finishes; the flag
    /// clears when the sidecar next reports idle. At that finish edge
    /// `apply_snapshot` emits one `task:updated` so the top-right toast can
    /// report the backgrounded turn is done (the only signal the user gets,
    /// since the pill was hidden the whole time).
    pub async fn background_current(&self) {
        // The whole check-set-broadcast runs under the Inner lock, which
        // apply_snapshot also holds across ITS flag reads + broadcast: this
        // is what makes the two atomic. Without it, the turn's final Idle
        // snapshot could land between our busy-check and flag-set — the flag
        // would outlive the turn it referred to and mask the ENTIRE next
        // session as Background (invisible pill, audio-only conversation).
        let mut inner = self.shared.inner.lock().unwrap();
        let busy = !matches!(
            self.shared.state_tx.borrow().state,
            SessionState::Idle | SessionState::Error | SessionState::Background
        );
        if !busy {
            eprintln!("[sidecar] background_current ignored: nothing in flight");
            return;
        }
        inner.backgrounded = true;
        let (mode, sid) = {
            let cur = self.shared.state_tx.borrow();
            (cur.mode, cur.session_id.clone())
        };
        self.shared.broadcast(SessionState::Background, mode, sid);
    }

    /// "Not now": suppress wake gestures for `mins` minutes (bridge-local
    /// flag; the sidecar never sees dropped wakes) and silence whatever is
    /// running now.
    pub async fn snooze(&self, mins: u64) {
        self.shared.inner.lock().unwrap().snoozed_until =
            Some(Instant::now() + Duration::from_secs(mins * 60));
        self.end_session().await;
    }

    /// The user spoke over exec: flush TTS immediately, keep the turn running
    /// (unlike `cancel`). Maps 1:1 to the sidecar's `barge_in`.
    // No gesture routes here yet: hands-free barge-in detection (VAD while
    // speaking) is a later phase; the protocol verb ships now so the seam is
    // complete. Remove the allow with the first caller.
    #[allow(dead_code)]
    pub async fn barge_in(&self) {
        self.shared.write_priority(&host::barge_in());
    }

    /// Reverse Flow F ("give me the pill back"): re-announce the CURRENT board
    /// snapshot unchanged, deliberately bypassing [`Shared::broadcast`]'s
    /// dedupe. main.rs's state pump reacts to the watch tick and re-shows the
    /// pill; the mirrored `state:changed` keeps webviews consistent with the
    /// board.
    pub async fn collapse_to_pill(&self) {
        let snap = self.shared.state_tx.borrow().clone();
        self.shared.state_tx.send_replace(snap.clone());
        emit_all(&self.shared.app, EV_STATE_CHANGED, snap);
    }

    /// Stop the child: polite `shutdown` line, close stdin, wait up to 2 s,
    /// then kill — no zombie node processes. Idempotent; also runs on Drop.
    /// Blocks the calling thread for up to the grace period, so main.rs calls
    /// it from app-exit teardown (`RunEvent::Exit`), not from an async handler.
    pub fn shutdown(&self) {
        {
            let mut inner = self.shared.inner.lock().unwrap();
            if inner.shutting_down {
                return; // second call (e.g. explicit shutdown then Drop)
            }
            inner.shutting_down = true; // reader thread: EOF is expected now
        }
        self.shared.write_priority(&host::shutdown());
        // Drain accepted priority work, then let the writer drop ChildStdin as
        // a second EOF signal. A wedged writer is handled by the same bounded
        // process-tree kill used below; shutdown never waits indefinitely.
        self.shared.writer.begin_close();
        let writer_closed = self.shared.writer.wait_closed(SHUTDOWN_GRACE);
        if !writer_closed {
            eprintln!("[sidecar] writer did not close within {SHUTDOWN_GRACE:?}");
        }
        let child = self.shared.child.lock().unwrap().take();
        let Some(mut child) = child else { return };
        let deadline = Instant::now() + SHUTDOWN_GRACE;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break, // exited within the grace period
                Ok(None) => {
                    if Instant::now() >= deadline {
                        eprintln!("[sidecar] no exit after {SHUTDOWN_GRACE:?}; killing");
                        kill_sidecar_tree(&mut child);
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(e) => {
                    eprintln!("[sidecar] try_wait failed: {e}");
                    kill_sidecar_tree(&mut child);
                    break;
                }
            }
        }
    }
}

impl Drop for SidecarBridge {
    /// Last line of defense against orphaned node processes: Drop funnels
    /// into the same idempotent shutdown() the app-exit path calls.
    fn drop(&mut self) {
        self.shutdown();
    }
}

// --- child process teardown -------------------------------------------------------

/// Hard-kill the sidecar and everything it spawned, then reap it. On unix the
/// child leads its own process group (`process_group(0)` in spawn), so the
/// SIGKILL goes to the WHOLE group: the `tsx` wrapper, the `node` interpreter
/// it spawned, and the execd audio engine under that. `Child::kill` alone
/// would reach only the wrapper — in the wedged-sidecar case this backstop
/// exists for, node (and the microphone it holds) would outlive the app.
fn kill_sidecar_tree(child: &mut Child) {
    #[cfg(unix)]
    // Plain English: a negative pid means "every process in the group led by
    // |pid|" — one syscall fells the whole tree. `unsafe` only because it is
    // a raw C call; it cannot corrupt our own process.
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill(); // non-unix path; harmless no-op when already dead
    let _ = child.wait(); // reap — kill alone leaves a zombie
}

// --- exec root resolution --------------------------------------------------------

/// Find the TS repo root (the package named "exec-core"). `EXEC_TS_ROOT` wins
/// unconditionally (dev override / packaged-app config); otherwise walk up
/// the directory tree from the executable and from the cwd until a matching
/// `package.json` appears.
fn resolve_vox_root() -> Result<PathBuf, String> {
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
        let mut dir: Option<&std::path::Path> = Some(start);
        while let Some(d) = dir {
            // The core package is either `d` itself (old flat layout) or, in the
            // monorepo layout, `d/packages/core` (docs/ARCHITECTURE.md). Check
            // both at every ancestor so the walk finds voxy from anywhere — e.g.
            // climbing from apps/desktop/src-tauri to the repo root, then down
            // into packages/core.
            for candidate in [d.to_path_buf(), d.join("packages/core")] {
                if package_is_exec_core(&candidate.join("package.json")) {
                    return Ok(candidate);
                }
            }
            dir = d.parent();
        }
    }
    Err(format!(
        "could not locate the Exec TS root (no package.json named \"exec-core\" above {:?}); \
         set EXEC_TS_ROOT",
        starts
    ))
}

/// True when `pkg` is a readable package.json whose "name" is "exec-core".
/// Any read/parse failure is just "not it" — the walk keeps going.
fn package_is_exec_core(pkg: &std::path::Path) -> bool {
    let Ok(text) = std::fs::read_to_string(pkg) else {
        return false;
    };
    serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|v| v.get("name").and_then(|n| n.as_str()).map(str::to_owned))
        .as_deref()
        == Some("exec-core")
}

// --- reader thread (sidecar stdout → events) ---------------------------------------

/// Per-reader bookkeeping that never needs to be shared with the command
/// surface, so it lives on the thread's stack instead of behind the lock.
#[derive(Default)]
struct ReaderState {
    /// toolCallId → (tool name, start time). `tool_result` carries neither a
    /// name nor an elapsed time, so we remember both from the `tool_call`.
    tools: HashMap<String, (String, Instant)>,
    /// Approval gates already announced; dedupes on toolCallId so a re-sent
    /// snapshot/event can't stack duplicate gate rows in the UI.
    gates_emitted: HashSet<String>,
    /// Previous snapshot state; edge-detects "entered narrating" → tts:playing.
    last_exec: Option<ExecState>,
    /// Previous partial; snapshots re-send everything, so only a CHANGED
    /// non-empty partial becomes an stt:partial event.
    last_partial: String,
    /// Previous session error; same dedupe reason as `last_partial`.
    last_error: Option<String>,
    /// Previous turn's finalized utterance; edge-detects a new user turn so the
    /// committed user text becomes an `stt:final` (the core has no final-STT
    /// moment of its own — it lands in `current_turn.utterance`, and interim
    /// partials may be skipped entirely for short/one-shot recognitions).
    last_utterance: Option<String>,
    /// Last emitted task event timestamp by task id. Snapshot flow is full-state,
    /// so this prevents replaying the same recent event on every snapshot.
    last_task_event_ts: HashMap<String, i64>,
    /// A `fatal` line was seen; suppresses the follow-up 'sidecar exited'
    /// broadcast (the fatal already put the board in Error with the reason).
    saw_fatal: bool,
}

/// The reader thread's whole life: block on the sidecar's stdout, decode each
/// line, map it. Runs on a plain std thread because it is 99% blocked on a
/// pipe read; async buys nothing here.
///
/// Events this bridge NEVER emits, and why (the complete absence list):
/// - `session:list_updated` — session lifecycle is driven by chat tabs; durable
///   conversation-list hydration lands through the SQLite store separately.
/// - `perms:changed` — macOS TCC grants are a native concern (context/); the
///   TS core knows nothing about them. Unchanged ownership.
fn reader_main(
    shared: &Arc<Shared>,
    stdout: ChildStdout,
    ready_tx: oneshot::Sender<Result<(), String>>,
) {
    let mut ready_tx = Some(ready_tx);
    let mut r = ReaderState::default();
    for line in BufReader::new(stdout).lines() {
        let Ok(line) = line else {
            break; // pipe error = child is gone; fall through to exit handling
        };
        if line.trim().is_empty() {
            continue;
        }
        let msg = match decode_sidecar_line(&line) {
            Ok(m) => m,
            Err(e) => {
                // Contract: one malformed line must never take the host down.
                // Log a bounded prefix only — a malformed line can also be a
                // huge one, and it must not explode the log either.
                let prefix: String = line.chars().take(2000).collect();
                eprintln!("[sidecar] dropped unparseable stdout line ({e}): {prefix}");
                continue;
            }
        };
        match msg {
            SidecarToHost::ReadyMsg(ReadyMsg {
                v,
                session_id,
                voice_ok,
                engine_ok,
                brain,
                model,
                ..
            }) => {
                let Some(tx) = ready_tx.take() else {
                    eprintln!("[sidecar] duplicate ready ignored");
                    continue;
                };
                if v != i64::from(PROTOCOL_VERSION) {
                    let _ = tx.send(Err(format!(
                        "sidecar protocol version mismatch: host speaks {PROTOCOL_VERSION}, \
                         sidecar answered {v}"
                    )));
                    return; // spawn() kills the child; nothing more to read
                }
                // Store BEFORE signaling: once spawn() returns, session_id()
                // must already be answerable from any thread.
                let _ = shared.ready.set(ReadyInfo {
                    session_id: session_id.unwrap_or_default(),
                    voice_ok,
                    engine_ok,
                    brain,
                    model,
                });
                let _ = tx.send(Ok(()));
            }
            // fatal is matched BEFORE the pre-ready catch-all below: at
            // handshake time it is the only failure the sidecar actually
            // sends (version mismatch on hello, boot() rejection), and its
            // exact message must reach spawn()'s Err — swallowed as a
            // generic "pre-ready message", the one line explaining a broken
            // boot would survive only as interleaved stderr noise.
            SidecarToHost::FatalMsg(FatalMsg { message, .. }) => {
                r.saw_fatal = true;
                eprintln!("[sidecar] fatal: {message}");
                if let Some(tx) = ready_tx.take() {
                    // Handshake still open: fail it with the sidecar's own
                    // reason. spawn() kills the child; nothing more to read.
                    let _ = tx.send(Err(message));
                    return;
                }
                // Post-ready fatal is an internal runtime failure. The host
                // retries it as one bounded recovery cycle and publishes a
                // user-visible failure only if that cycle is exhausted.
                shared.writer.health.lock().unwrap().unhealthy = true;
                emit_core_runtime_failure(&shared.app);
            }
            // Anything else before ready would violate the contract; skip
            // rather than emit events carrying an empty session id.
            _ if ready_tx.is_some() => {
                eprintln!("[sidecar] ignoring pre-ready message: {line}");
            }
            SidecarToHost::AuthTokenRequiredMsg(AuthTokenRequiredMsg {
                min_validity_seconds,
                observed_generation: _,
                ..
            }) => {
                let Some(service) = shared.app.try_state::<Arc<crate::auth::AuthService>>() else {
                    continue;
                };
                let service = service.inner().clone();
                let shared = shared.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok((token, expires_at, generation)) =
                        service.ensure(min_validity_seconds.max(0)).await
                    {
                        shared.write_priority(&host::auth_session(token, expires_at, generation));
                    }
                });
            }
            SidecarToHost::SnapshotMsg(SnapshotMsg {
                session_id,
                snapshot,
                ..
            }) => apply_snapshot(shared, &session_id, &snapshot, &mut r),
            SidecarToHost::EventMsg(EventMsg {
                session_id, event, ..
            }) => apply_event(shared, &session_id, &event, &mut r),
            SidecarToHost::QueueStateMsg(QueueStateMsg {
                session_id, queued, ..
            }) => emit_all(
                &shared.app,
                EV_TASK_UPDATED,
                TaskUpdated {
                    session_id,
                    task_id: None,
                    status: if queued { "queued" } else { "running" }.to_string(),
                    phase: Some(if queued { "queued" } else { "planning" }.to_string()),
                    summary: if queued {
                        "Waiting for an agent slot"
                    } else {
                        "Turn started"
                    }
                    .to_string(),
                    detail: None,
                    worker_role: None,
                    model_provider: None,
                    model: None,
                    tool_policy: None,
                    merge_state: None,
                    memory_used_notes: None,
                },
            ),
            // level → audio:level. The TS core ships a single RMS value (no
            // spectrum), so the same value fills 8 bands: the pill's waveform
            // still breathes with loudness, just without per-band shape.
            SidecarToHost::LevelMsg(LevelMsg { v, .. }) => {
                let rms = v.clamp(0.0, 1.0) as f32;
                emit_all(
                    &shared.app,
                    EV_AUDIO_LEVEL,
                    AudioLevel {
                        rms,
                        peaks: vec![rms; 8],
                    },
                );
            }
        }
    }
    // EOF. Silent when expected (shutdown() flagged it, a handshake failure
    // flagged it, or a fatal already put the board in Error). Otherwise the
    // child died under us: broadcast Error + the exact message the contract
    // pins ('sidecar exited'). Deliberately NO auto-respawn here — restart
    // policy (backoff, user-visible retry) is a later-phase decision; a
    // blind respawn loop could hammer a broken boot forever.
    let expected = shared.inner.lock().unwrap().shutting_down;
    if !expected && !r.saw_fatal && ready_tx.is_none() {
        shared.writer.health.lock().unwrap().unhealthy = true;
        eprintln!("[sidecar] child exited unexpectedly");
        emit_core_runtime_failure(&shared.app);
    }
}

/// Internal host-only signal. The UI must not see the implementation runtime
/// fail until main.rs has exhausted its bounded recovery cycle.
fn emit_core_runtime_failure(app: &AppHandle) {
    let _ = app.emit("exec:core-runtime-failed", ());
}

/// Map one full snapshot onto the board + the derived events. Snapshots are
/// wholesale truth (never deltas), so everything here is edge-detected
/// against [`ReaderState`] to avoid re-emitting unchanged facts.
fn apply_snapshot(shared: &Arc<Shared>, session_id: &str, snap: &Snapshot, r: &mut ReaderState) {
    // narrating ENTER → tts:playing (the overlay's speaking glow). Only the
    // edge: snapshots repeat while speech continues.
    if snap.state == ExecState::Narrating && r.last_exec != Some(ExecState::Narrating) {
        emit_all(&shared.app, EV_TTS_PLAYING, serde_json::json!({}));
    }
    r.last_exec = Some(snap.state);

    // Non-empty, CHANGED partial → stt:partial (each overwrites the last in
    // the UI, so dropping unchanged repeats is free).
    if !snap.partial.is_empty() && snap.partial != r.last_partial {
        emit_all(
            &shared.app,
            EV_STT_PARTIAL,
            SttText {
                text: snap.partial.clone(),
            },
        );
    }
    r.last_partial.clone_from(&snap.partial);

    // New finalized user utterance → stt:final. The core has no final-STT event
    // of its own; the committed text appears in current_turn.utterance the moment
    // a turn begins. Interim partials can be skipped entirely (short utterances,
    // one-shot recognition), so relying on stt:partial alone can leave the user's
    // line blank — this guarantees the finished utterance always reaches the UI.
    let utterance = snap.current_turn.as_ref().map(|t| t.utterance.clone());
    if let Some(text) = &utterance {
        if !text.is_empty() && r.last_utterance.as_deref() != Some(text.as_str()) {
            emit_all(&shared.app, EV_STT_FINAL, SttText { text: text.clone() });
        }
    }
    r.last_utterance = utterance;

    // Session-level error → error event (once per distinct message). The
    // Error STATE rides the normal state mapping below.
    if let Some(err) = &snap.error {
        if r.last_error.as_deref() != Some(err.as_str()) {
            emit_all(
                &shared.app,
                EV_ERROR,
                ErrorEvent {
                    kind: "session".to_string(),
                    message: err.clone(),
                    fix_deeplink: None,
                    transient: false,
                },
            );
        }
    }
    r.last_error.clone_from(&snap.error);

    // snapshot.permission now carries task/tool ownership for task-aware
    // approval state, but the approval EVENT is still emitted from the richer
    // `permission_request` kernel event in apply_event(); here the open gate
    // only shows up as state `awaiting` → Acting.

    for task in &snap.tasks {
        let Some(event) = task.recent_events.last() else {
            continue;
        };
        if r.last_task_event_ts.get(&task.id).copied().unwrap_or(0) >= event.ts {
            continue;
        }
        r.last_task_event_ts.insert(task.id.clone(), event.ts);
        emit_all(
            &shared.app,
            EV_TASK_UPDATED,
            TaskUpdated {
                session_id: session_id.to_string(),
                task_id: Some(task.id.clone()),
                status: task_state_label(event.state).to_string(),
                phase: Some(task_phase_label(event.phase).to_string()),
                summary: event.summary.clone(),
                detail: event.detail.clone(),
                worker_role: task.worker_role.map(worker_role_label).map(str::to_string),
                model_provider: task
                    .model_assignment
                    .as_ref()
                    .map(|assignment| assignment.provider.clone()),
                model: task
                    .model_assignment
                    .as_ref()
                    .map(|assignment| assignment.model.clone())
                    .or_else(|| Some(task.model.clone())),
                tool_policy: task
                    .tool_policy
                    .map(worker_tool_policy_label)
                    .map(str::to_string),
                merge_state: Some(merge_state_label(snap.merge.state).to_string()),
                memory_used_notes: Some(snap.memory_activity.used_notes.max(0) as u32),
            },
        );
    }

    // State mapping (full table on map_exec_state). Mode = opening gesture,
    // tracked in Inner; a sidecar-side lock (e.g. lock engaged by voice)
    // still forces HandsFree so the broadcast can never contradict the state.
    // The broadcast stays INSIDE the lock scope on purpose: flag reads and
    // the broadcast they feed must be atomic with background_current's
    // check-set-broadcast (see the Inner doc) or a stale `backgrounded`
    // flag can survive the turn it referred to.
    {
        let mut inner = shared.inner.lock().unwrap();
        if snap.state == ExecState::Locked {
            inner.mode = Some(Mode::HandsFree);
        }
        let mapped = map_exec_state(snap.state);
        // Remembered so a summon during Flow D can restore the true face.
        inner.last_unmasked = Some(mapped);
        if mapped == SessionState::Idle {
            // A turn that was sent to the background (Flow D) has now finished
            // off-screen. This is the ONE moment the user gets no other signal
            // — the pill was hidden the whole time — so surface a result toast
            // before clearing the flag. Emitting under the Inner lock is safe:
            // emit_all is synchronous and lock-free (see the Inner doc).
            if inner.backgrounded {
                emit_all(
                    &shared.app,
                    EV_TASK_UPDATED,
                    TaskUpdated {
                        session_id: session_id.to_string(),
                        task_id: None,
                        status: "done".to_string(),
                        phase: None,
                        summary: "Background task finished".to_string(),
                        detail: None,
                        worker_role: None,
                        model_provider: None,
                        model: None,
                        tool_policy: None,
                        merge_state: Some(merge_state_label(snap.merge.state).to_string()),
                        memory_used_notes: Some(snap.memory_activity.used_notes.max(0) as u32),
                    },
                );
            }
            // Turn/session over: the background flag has served its purpose
            // and the next gesture decides the next mode.
            inner.backgrounded = false;
            inner.mode = None;
        }
        let state = apply_background(snap.state, inner.backgrounded);
        // At Idle the board carries no mode/session (`AppState::idle()`'s
        // resting shape); everywhere else the ready session id is stamped so
        // the UI's session filter lines up with agent:token / agent:tool.
        let (mode, session_id) = if state == SessionState::Idle {
            (None, None)
        } else {
            (
                Some(inner.mode.unwrap_or(Mode::PushToTalk)),
                Some(session_id.to_string()),
            )
        };
        shared.broadcast(state, mode, session_id);
    }
}

fn task_state_label(state: crate::sidecar::protocol::TaskState) -> &'static str {
    match state {
        crate::sidecar::protocol::TaskState::Queued => "queued",
        crate::sidecar::protocol::TaskState::Running => "running",
        crate::sidecar::protocol::TaskState::WaitingForPermission => "waiting_for_permission",
        crate::sidecar::protocol::TaskState::Blocked => "blocked",
        crate::sidecar::protocol::TaskState::Completed => "completed",
        crate::sidecar::protocol::TaskState::Cancelled => "cancelled",
        crate::sidecar::protocol::TaskState::Failed => "failed",
    }
}

fn task_phase_label(phase: crate::sidecar::protocol::TaskPhase) -> &'static str {
    match phase {
        crate::sidecar::protocol::TaskPhase::Queued => "queued",
        crate::sidecar::protocol::TaskPhase::Planning => "planning",
        crate::sidecar::protocol::TaskPhase::Reading => "reading",
        crate::sidecar::protocol::TaskPhase::Editing => "editing",
        crate::sidecar::protocol::TaskPhase::Testing => "testing",
        crate::sidecar::protocol::TaskPhase::Permission => "permission",
        crate::sidecar::protocol::TaskPhase::Blocked => "blocked",
        crate::sidecar::protocol::TaskPhase::Done => "done",
    }
}

fn worker_role_label(role: crate::sidecar::protocol::WorkerRole) -> &'static str {
    match role {
        crate::sidecar::protocol::WorkerRole::Planner => "planner",
        crate::sidecar::protocol::WorkerRole::Researcher => "researcher",
        crate::sidecar::protocol::WorkerRole::Coder => "coder",
        crate::sidecar::protocol::WorkerRole::Reviewer => "reviewer",
        crate::sidecar::protocol::WorkerRole::Verifier => "verifier",
        crate::sidecar::protocol::WorkerRole::Summarizer => "summarizer",
    }
}

fn worker_tool_policy_label(policy: crate::sidecar::protocol::WorkerToolPolicy) -> &'static str {
    match policy {
        crate::sidecar::protocol::WorkerToolPolicy::ReadOnly => "read_only",
        crate::sidecar::protocol::WorkerToolPolicy::Write => "write",
        crate::sidecar::protocol::WorkerToolPolicy::Verify => "verify",
        crate::sidecar::protocol::WorkerToolPolicy::NoTools => "no_tools",
    }
}

fn merge_state_label(state: crate::sidecar::protocol::MergeState) -> &'static str {
    match state {
        crate::sidecar::protocol::MergeState::Idle => "idle",
        crate::sidecar::protocol::MergeState::Merging => "merging",
        crate::sidecar::protocol::MergeState::Recovering => "recovering",
        crate::sidecar::protocol::MergeState::Blocked => "blocked",
        crate::sidecar::protocol::MergeState::Done => "done",
    }
}

/// Map one live kernel event onto the UI event vocabulary. Complete table:
/// - `assistant_text_delta`  → `agent:token` (streaming caption)
/// - `tool_call`             → `agent:tool` status Running
/// - `tool_result`           → `agent:tool` status Ok/Error (name + elapsed
///   recovered from the matching tool_call via [`ReaderState::tools`])
/// - `permission_request`    → `agent:approval_needed` (once per toolCallId)
/// - `turn_end{interrupted}` → `tts:flushed` (barge-in drain finished; safe
///   to show the mic as live). Non-interrupted turn ends emit nothing — the
///   snapshot's state change covers them.
/// - `error`                 → `error`
/// - `reasoning`, `assistant_text_final`, `assistant_text`, `turn_start`
///   → intentionally dropped: the snapshot flow already carries their
///   content (reasoning list, transcript rows, currentTurn.utterance).
fn apply_event(shared: &Arc<Shared>, session_id: &str, ev: &CanonicalEvent, r: &mut ReaderState) {
    // Persistence is a host-side tap: UI delivery can evolve independently,
    // while every canonical frame is durably keyed by its conversation/session.
    if let Err(error) = persist_event(shared, session_id, ev) {
        eprintln!("[store] event persistence failed session={session_id}: {error}");
    }
    // The generated envelope is authoritative. The nested canonical event also
    // carries an id, but routing must not depend on payload internals.
    let sid = session_id.to_string();
    match ev.type_ {
        EventType::AssistantTextDelta => {
            emit_all(
                &shared.app,
                EV_AGENT_TOKEN,
                AgentToken {
                    session_id: sid,
                    text: payload_str(&ev.payload, "text"),
                },
            );
        }
        EventType::ToolCall => {
            let id = payload_str(&ev.payload, "toolCallId");
            let name = payload_str(&ev.payload, "name");
            let args = ev.payload.get("args").cloned().unwrap_or_default();
            r.tools.insert(id.clone(), (name.clone(), Instant::now()));
            emit_all(
                &shared.app,
                EV_AGENT_TOOL,
                AgentTool {
                    session_id: sid,
                    id,
                    summary: tool_summary(&name, &args),
                    name,
                    result: None,
                    status: ToolStatus::Running,
                    elapsed_ms: 0,
                },
            );
        }
        EventType::ToolResult => {
            let id = payload_str(&ev.payload, "toolCallId");
            // Unknown id (e.g. reader started mid-turn): name falls back to
            // the id and elapsed to 0 — a slightly bare row beats a lost one.
            let (name, elapsed_ms) = match r.tools.remove(&id) {
                Some((name, started)) => (name, started.elapsed().as_millis() as u64),
                None => (id.clone(), 0),
            };
            let ok = ev
                .payload
                .get("ok")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            emit_all(
                &shared.app,
                EV_AGENT_TOOL,
                AgentTool {
                    session_id: sid,
                    id,
                    name,
                    summary: clip(&payload_str(&ev.payload, "summary")),
                    result: tool_result_body(&ev.payload),
                    status: if ok {
                        ToolStatus::Ok
                    } else {
                        ToolStatus::Error
                    },
                    elapsed_ms,
                },
            );
        }
        EventType::PermissionRequest => {
            let id = payload_str(&ev.payload, "toolCallId");
            // Once per gate: HashSet::insert is false when already announced.
            if !r.gates_emitted.insert(id.clone()) {
                return;
            }
            let action = payload_str(&ev.payload, "action");
            let command = payload_str(&ev.payload, "command");
            let description = if command.is_empty() {
                action
            } else {
                format!("{action}: {command}")
            };
            emit_all(
                &shared.app,
                EV_AGENT_APPROVAL_NEEDED,
                ApprovalNeeded {
                    id,
                    description,
                    risk: map_risk(&payload_str(&ev.payload, "risk")),
                },
            );
        }
        EventType::TurnEnd => {
            let focused = shared.inner.lock().unwrap().focused_session_id.clone();
            if focused.as_deref() != Some(session_id) {
                emit_all(
                    &shared.app,
                    EV_TASK_UPDATED,
                    TaskUpdated {
                        session_id: sid.clone(),
                        task_id: None,
                        status: "done".to_string(),
                        phase: None,
                        summary: "Background reply ready".to_string(),
                        detail: None,
                        worker_role: None,
                        model_provider: None,
                        model: None,
                        tool_policy: None,
                        merge_state: None,
                        memory_used_notes: None,
                    },
                );
            }
            let interrupted = ev
                .payload
                .get("interrupted")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            if interrupted {
                emit_all(&shared.app, EV_TTS_FLUSHED, serde_json::json!({}));
            }
        }
        EventType::Error => {
            emit_all(
                &shared.app,
                EV_ERROR,
                ErrorEvent {
                    kind: "agent".to_string(),
                    message: payload_str(&ev.payload, "message"),
                    fix_deeplink: None,
                    transient: ev
                        .payload
                        .get("recoverable")
                        .and_then(serde_json::Value::as_bool)
                        .unwrap_or(false),
                },
            );
        }
        // Content already carried by the snapshot flow; see the doc table.
        EventType::MemoryResult => {
            emit_all(
                &shared.app,
                crate::ipc::EV_MEMORY_RESULT,
                ev.payload.clone(),
            );
        }
        EventType::MemoryItem => {
            emit_all(&shared.app, crate::ipc::EV_MEMORY_ITEM, ev.payload.clone());
        }
        EventType::MemoryList => {
            emit_all(&shared.app, crate::ipc::EV_MEMORY_LIST, ev.payload.clone());
        }
        EventType::MemoryStats => {
            emit_all(&shared.app, crate::ipc::EV_MEMORY_STATS, ev.payload.clone());
        }
        EventType::MemoryChanged => {
            emit_all(
                &shared.app,
                crate::ipc::EV_MEMORY_CHANGED,
                ev.payload.clone(),
            );
        }
        EventType::Reasoning
        | EventType::AssistantTextFinal
        | EventType::AssistantText
        | EventType::TurnStart => {}
    }
}

// --- small helpers -------------------------------------------------------------

const RAW_MAX_CHARS: usize = 16_384;

fn persist_event(
    shared: &Arc<Shared>,
    session_id: &str,
    ev: &CanonicalEvent,
) -> Result<(), String> {
    let store = shared
        .app
        .try_state::<Arc<crate::store::Store>>()
        .ok_or_else(|| "store unavailable".to_string())?;
    let auth = shared
        .app
        .try_state::<Arc<crate::auth::AuthService>>()
        .ok_or_else(|| "auth unavailable".to_string())?;
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    let event_type = event_type_name(ev.type_);
    let row_id = format!("{session_id}:{}:{}:{event_type}", ev.turn_id, ev.seq);
    let now = ev.ts;
    let payload = bounded_json(&serde_json::to_value(ev).unwrap_or_default());
    store.insert_event(crate::store::NewEvent {
        id: &row_id,
        conversation_id: session_id,
        user_id: &user_id,
        turn_id: Some(ev.turn_id),
        seq: ev.seq,
        event_type,
        payload_json: Some(&payload),
        now,
    })?;

    match ev.type_ {
        EventType::TurnStart => {
            let content = payload_str(&ev.payload, "utterance");
            if !content.is_empty() {
                store.insert_message(crate::store::NewMessage {
                    id: &format!("{row_id}:message"),
                    conversation_id: session_id,
                    user_id: &user_id,
                    turn_id: Some(ev.turn_id),
                    seq: ev.seq,
                    role: "user",
                    content: &content,
                    now,
                })?;
            }
        }
        EventType::AssistantTextFinal | EventType::AssistantText => {
            let content = payload_str(&ev.payload, "text");
            if !content.is_empty() {
                store.insert_message(crate::store::NewMessage {
                    id: &format!("{row_id}:message"),
                    conversation_id: session_id,
                    user_id: &user_id,
                    turn_id: Some(ev.turn_id),
                    seq: ev.seq,
                    role: "assistant",
                    content: &content,
                    now,
                })?;
            }
        }
        EventType::ToolCall => {
            let call_id = payload_str(&ev.payload, "toolCallId");
            let args = bounded_json(ev.payload.get("args").unwrap_or(&serde_json::Value::Null));
            store.insert_tool_call(crate::store::NewToolCall {
                id: &format!("{row_id}:call"),
                conversation_id: session_id,
                message_id: None,
                user_id: &user_id,
                tool_call_id: Some(&call_id),
                name: &payload_str(&ev.payload, "name"),
                args_json: Some(&args),
                now,
            })?;
        }
        EventType::ToolResult => {
            let call_id = payload_str(&ev.payload, "toolCallId");
            let raw = bounded_json(ev.payload.get("raw").unwrap_or(&serde_json::Value::Null));
            store.insert_tool_result(crate::store::NewToolResult {
                id: &format!("{row_id}:result"),
                tool_call_id: &call_id,
                conversation_id: session_id,
                user_id: &user_id,
                ok: ev
                    .payload
                    .get("ok")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false),
                summary: Some(&payload_str(&ev.payload, "summary")),
                raw_json: Some(&raw),
                now,
            })?;
        }
        _ => {}
    }
    Ok(())
}

fn bounded_json(value: &serde_json::Value) -> String {
    let text = serde_json::to_string(value).unwrap_or_else(|_| "null".to_string());
    let original_chars = text.chars().count();
    if original_chars <= RAW_MAX_CHARS {
        return text;
    }

    // Truncating serialized JSON directly can leave an invalid document. Store
    // a valid, self-describing envelope instead. Reduce the prefix until JSON
    // escaping also fits inside the same persistence bound.
    let mut prefix_chars = RAW_MAX_CHARS / 2;
    loop {
        let prefix: String = text.chars().take(prefix_chars).collect();
        let clipped = serde_json::json!({
            "clipped": true,
            "encoding": "serialized_json_prefix",
            "originalChars": original_chars,
            "prefix": prefix,
        })
        .to_string();
        if clipped.chars().count() <= RAW_MAX_CHARS || prefix_chars == 0 {
            return clipped;
        }
        prefix_chars /= 2;
    }
}

fn event_type_name(event_type: EventType) -> &'static str {
    match event_type {
        EventType::Reasoning => "reasoning",
        EventType::ToolCall => "tool_call",
        EventType::ToolResult => "tool_result",
        EventType::AssistantTextDelta => "assistant_text_delta",
        EventType::AssistantTextFinal => "assistant_text_final",
        EventType::AssistantText => "assistant_text",
        EventType::TurnStart => "turn_start",
        EventType::TurnEnd => "turn_end",
        EventType::PermissionRequest => "permission_request",
        EventType::Error => "error",
        EventType::MemoryResult => "memory_result",
        EventType::MemoryItem => "memory_item",
        EventType::MemoryList => "memory_list",
        EventType::MemoryStats => "memory_stats",
        EventType::MemoryChanged => "memory_changed",
    }
}

/// Pull a string field out of a free-form JSON payload ("" when absent/not a
/// string — payload shapes are documented, not statically typed).
fn payload_str(payload: &StringUnknownRecord, key: &str) -> String {
    payload
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

/// Convert a settled tool's free-form `raw` payload into bounded display text.
fn tool_result_body(payload: &StringUnknownRecord) -> Option<String> {
    let raw = payload.get("raw")?;
    if raw.is_null() {
        return None;
    }
    let text = raw
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| serde_json::to_string_pretty(raw).unwrap_or_default());
    if text.is_empty() {
        return None;
    }
    let mut out: String = text.chars().take(TOOL_RESULT_MAX_CHARS).collect();
    if out.chars().count() < text.chars().count() {
        out.push_str("… [result truncated]");
    }
    Some(out)
}

/// One row-sized summary for a starting tool call: the tool name plus its
/// compact args, clipped — the overlay row is the audience, not a log.
fn tool_summary(name: &str, args: &serde_json::Value) -> String {
    let compact = serde_json::to_string(args).unwrap_or_default();
    if compact.is_empty() || compact == "{}" || compact == "null" {
        name.to_string()
    } else {
        clip(&format!("{name} {compact}"))
    }
}

/// Clip to the first line, max [`SUMMARY_MAX_CHARS`] chars, with an ellipsis
/// when anything was dropped — tool summaries must stay one row tall.
fn clip(s: &str) -> String {
    let first = s.lines().next().unwrap_or("");
    let mut out: String = first.chars().take(SUMMARY_MAX_CHARS).collect();
    if out.chars().count() < first.chars().count() || s.lines().nth(1).is_some() {
        out.push('…');
    }
    out
}

// --- tests ----------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn test_writer() -> SidecarWriter {
        SidecarWriter {
            queue: Arc::new((Mutex::new(WriterState::default()), Condvar::new())),
            health: Arc::new(Mutex::new(WriterHealth::default())),
            normal_capacity: 2,
            priority_capacity: 2,
        }
    }

    #[test]
    fn normal_saturation_never_consumes_reserved_priority_capacity() {
        let writer = test_writer();
        for index in 0..writer.normal_capacity {
            assert_eq!(
                writer.normal(&host::memory_get(index.to_string())),
                WriteAcceptance::Accepted
            );
        }
        assert_eq!(
            writer.normal(&host::memory_get("overflow".into())),
            WriteAcceptance::Rejected
        );
        assert_eq!(
            writer.priority(&host::interrupt()),
            WriteAcceptance::Accepted
        );
        let mut queue = writer.queue.0.lock().unwrap();
        let first: serde_json::Value =
            serde_json::from_str(&queue.pop_next().unwrap().line).unwrap();
        assert_eq!(first["t"], "interrupt");
    }

    #[test]
    fn coalesced_lane_retains_only_the_latest_state() {
        let writer = test_writer();
        assert_eq!(
            writer.coalesced(
                CoalescedKey::ModelProfile,
                &host::set_model_profile("fast".into())
            ),
            WriteAcceptance::Accepted
        );
        assert_eq!(
            writer.coalesced(
                CoalescedKey::ModelProfile,
                &host::set_model_profile("powerful".into())
            ),
            WriteAcceptance::Coalesced
        );
        let mut queue = writer.queue.0.lock().unwrap();
        assert_eq!(queue.coalesced.len(), 1);
        let latest: serde_json::Value =
            serde_json::from_str(&queue.pop_next().unwrap().line).unwrap();
        assert_eq!(latest["profile"], "powerful");
    }

    #[test]
    fn queued_writer_stall_is_detected_without_blocking_a_caller() {
        let writer = test_writer();
        assert_eq!(
            writer.normal(&host::memory_get("one".into())),
            WriteAcceptance::Accepted
        );
        writer.health.lock().unwrap().last_flush = Instant::now() - Duration::from_secs(6);
        assert!(writer.stalled(Instant::now(), Duration::from_secs(5)));
    }

    struct BlockingWriter {
        entered: Option<std::sync::mpsc::Sender<()>>,
        release: std::sync::mpsc::Receiver<()>,
    }

    impl Write for BlockingWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if let Some(entered) = self.entered.take() {
                let _ = entered.send(());
                let _ = self.release.recv();
            }
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn blocked_os_write_is_visible_to_independent_watchdog() {
        let writer = Arc::new(test_writer());
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let queue = writer.queue.clone();
        let health = writer.health.clone();
        let thread = std::thread::spawn(move || {
            writer_main(
                BlockingWriter {
                    entered: Some(entered_tx),
                    release: release_rx,
                },
                &queue,
                &health,
            );
        });
        assert_eq!(
            writer.normal(&host::memory_get("blocked".into())),
            WriteAcceptance::Accepted
        );
        entered_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("writer entered OS write");
        writer.health.lock().unwrap().write_started = Some(Instant::now() - Duration::from_secs(6));
        assert!(writer.stalled(Instant::now(), Duration::from_secs(5)));
        release_tx.send(()).unwrap();
        writer.begin_close();
        assert!(writer.wait_closed(Duration::from_secs(1)));
        thread.join().unwrap();
    }

    /// Every ExecState row of the mapping table, exactly as documented.
    #[test]
    fn state_table_maps_every_vox_state() {
        let table = [
            (ExecState::Idle, SessionState::Idle),
            (ExecState::Listening, SessionState::PttCapture),
            (ExecState::Locked, SessionState::HandsfreeLocked),
            (ExecState::Thinking, SessionState::Thinking),
            (ExecState::Narrating, SessionState::Speaking),
            (ExecState::Acting, SessionState::Acting),
            (ExecState::Awaiting, SessionState::Acting),
            (ExecState::Error, SessionState::Error),
        ];
        for (exec_state, expected) in table {
            assert_eq!(
                map_exec_state(exec_state),
                expected,
                "mapping for {exec_state:?}"
            );
        }
    }

    /// Flow D: the background flag masks every busy state.
    #[test]
    fn background_overrides_busy_states() {
        for busy in [
            ExecState::Listening,
            ExecState::Locked,
            ExecState::Thinking,
            ExecState::Narrating,
            ExecState::Acting,
        ] {
            assert_eq!(apply_background(busy, true), SessionState::Background);
        }
    }

    /// Idle (turn finished) and Error (must be visible) always win through
    /// the background mask; and without the flag nothing changes.
    #[test]
    fn background_never_masks_idle_or_error() {
        assert_eq!(apply_background(ExecState::Idle, true), SessionState::Idle);
        assert_eq!(
            apply_background(ExecState::Error, true),
            SessionState::Error
        );
        assert_eq!(
            apply_background(ExecState::Thinking, false),
            SessionState::Thinking
        );
    }

    /// An open permission gate (`awaiting`) pierces the background mask: the
    /// kernel is parked on it, so hiding it would stall the backgrounded
    /// task forever with no visible prompt. Plain `acting` stays masked.
    #[test]
    fn background_never_masks_awaiting_gate() {
        assert_eq!(
            apply_background(ExecState::Awaiting, true),
            SessionState::Acting
        );
        assert_eq!(
            apply_background(ExecState::Acting, true),
            SessionState::Background
        );
    }

    /// The kernel's two risk strings land on the UI's Low/High rungs.
    #[test]
    fn risk_safe_is_low_destructive_is_high() {
        assert_eq!(map_risk("safe"), Risk::Low);
        assert_eq!(map_risk("destructive"), Risk::High);
    }

    /// An unknown risk string must demand a click, never a voice "yes".
    #[test]
    fn unknown_risk_defaults_to_high() {
        assert_eq!(map_risk(""), Risk::High);
        assert_eq!(map_risk("mystery"), Risk::High);
    }

    #[test]
    fn bounded_json_remains_valid_when_clipped() {
        let value = serde_json::json!({ "raw": "x".repeat(RAW_MAX_CHARS * 2) });
        let bounded = bounded_json(&value);
        assert!(bounded.chars().count() <= RAW_MAX_CHARS);
        let parsed: serde_json::Value = serde_json::from_str(&bounded).expect("valid JSON");
        assert_eq!(parsed["clipped"], true);
        assert_eq!(
            parsed["originalChars"].as_u64(),
            Some((RAW_MAX_CHARS * 2 + 10) as u64)
        );
    }

    #[test]
    fn expanded_tool_result_is_bounded() {
        let payload = serde_json::json!({ "raw": "x".repeat(TOOL_RESULT_MAX_CHARS + 50) });
        let payload = StringUnknownRecord(payload.as_object().unwrap().clone());
        let result = tool_result_body(&payload).expect("result text");
        assert!(result.chars().count() <= TOOL_RESULT_MAX_CHARS + 21);
        assert!(result.ends_with("… [result truncated]"));
    }
}
