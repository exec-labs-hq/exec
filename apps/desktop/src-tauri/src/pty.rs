//! PTY management: creates real pseudo-terminal shells, streams output to the
//! owning webview, and routes keystrokes back.
//!
//! The terminal is a privileged local-code-execution surface. Keep this module
//! boring and defensive:
//! - PTY ids are client-owned strings, so the webview can subscribe before
//!   spawn and cannot miss the shell's first bytes.
//! - Output is emitted only to the invoking window, never broadcast globally.
//! - `cwd` is validated against registered repository/worktree roots.
//! - Reader output flows through a bounded channel and is coalesced before it
//!   crosses the Tauri event bridge.
//! - App exit explicitly closes all live PTYs.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{sync_channel, RecvTimeoutError};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD, Engine};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State, WebviewWindow};

use crate::auth::AuthService;
use crate::fs::ensure_registered_path;
use crate::login_env::login_environment;
use crate::reliability::{ServiceError, SuggestedActionKind};
use crate::store::{Store, ThreadKind};
use crate::terminal_agents::{ResolvedLaunch, TerminalAgentService};

const MIN_COLS: u16 = 2;
const MIN_ROWS: u16 = 1;
const DEFAULT_COLS: u16 = 80;
const DEFAULT_ROWS: u16 = 24;
const MAX_EVENT_BYTES: usize = 64 * 1024;
const OUTPUT_QUEUE_CHUNKS: usize = 256;
const COALESCE_WINDOW: Duration = Duration::from_millis(8);
const TERMINATION_WAIT_BOUND: Duration = Duration::from_secs(5);
/// How long a SIGTERM gets to be honoured before the escalation continues.
const TERMINATION_GRACE: Duration = Duration::from_millis(400);
const TERMINATION_POLL: Duration = Duration::from_millis(25);

// ---------------------------------------------------------------------------
// Platform shell selection
// ---------------------------------------------------------------------------

/// Return the best available interactive shell for the current platform.
fn preferred_shell() -> String {
    #[cfg(target_os = "windows")]
    {
        for candidate in ["pwsh", "powershell", "cmd"] {
            if which_exists(candidate) {
                return candidate.into();
            }
        }
        std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into())
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var("SHELL")
            .ok()
            .filter(|shell| shell_is_usable(shell))
            .unwrap_or_else(|| "/bin/sh".into())
    }
}

#[cfg(not(target_os = "windows"))]
fn shell_is_usable(shell: &str) -> bool {
    let path = Path::new(shell);
    path.is_absolute() && path.is_file()
}

/// Best-effort PATH probe without adding another dependency.
#[cfg(target_os = "windows")]
fn which_exists(name: &str) -> bool {
    let extensions: Vec<String> = std::env::var_os("PATHEXT")
        .map(|value| {
            value
                .to_string_lossy()
                .split(';')
                .filter(|item| !item.is_empty())
                .map(|item| item.trim_start_matches('.').to_ascii_lowercase())
                .collect()
        })
        .unwrap_or_else(|| vec!["exe".into(), "cmd".into(), "bat".into()]);

    std::env::var_os("PATH")
        .map(|paths| {
            std::env::split_paths(&paths).any(|dir| {
                if dir.join(name).is_file() {
                    return true;
                }
                extensions
                    .iter()
                    .any(|ext| dir.join(format!("{name}.{ext}")).is_file())
            })
        })
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// Public event payloads
// ---------------------------------------------------------------------------

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtyExitEvent {
    id: String,
    thread_id: String,
    reason: &'static str,
}

// ---------------------------------------------------------------------------
// Internal state
// ---------------------------------------------------------------------------

struct PtyInstance {
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    master: Box<dyn portable_pty::MasterPty + Send>,
    owner_label: String,
    user_id: String,
    thread_id: String,
}

pub struct PtyManager {
    ptys: Mutex<HashMap<String, PtyInstance>>,
}

impl PtyManager {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            ptys: Mutex::new(HashMap::new()),
        })
    }

    /// Whether one PTY id names a process this manager still owns.
    ///
    /// The authority for a session lease. Asking the manager, rather than
    /// tracking releases, means a crash, an app exit, or any teardown path that
    /// forgets to release still frees the provider session it held.
    pub fn is_live(&self, id: &str) -> bool {
        match self.ptys.lock() {
            Ok(ptys) => ptys.contains_key(id),
            Err(poisoned) => poisoned.into_inner().contains_key(id),
        }
    }

    pub fn close_all(&self) {
        let instances = match self.ptys.lock() {
            Ok(mut ptys) => ptys
                .drain()
                .map(|(_, instance)| instance)
                .collect::<Vec<_>>(),
            Err(error) => error
                .into_inner()
                .drain()
                .map(|(_, instance)| instance)
                .collect::<Vec<_>>(),
        };
        for mut instance in instances {
            // Exit uses the same escalation as every other close. A coding agent
            // holds a worktree, so "probably dead" is not good enough at the one
            // moment nobody is left to notice a survivor.
            let _ = terminate_pty(&mut instance);
        }
    }
}

fn ptys(
    manager: &Arc<PtyManager>,
) -> Result<MutexGuard<'_, HashMap<String, PtyInstance>>, ServiceError> {
    manager.ptys.lock().map_err(|_| ServiceError::internal())
}

fn pty_error(code: impl Into<String>, message: impl Into<String>, retryable: bool) -> ServiceError {
    ServiceError::new(code, message, retryable)
}

fn normalize_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.max(MIN_COLS),
        rows: rows.max(MIN_ROWS),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn initial_size(cols: u16, rows: u16) -> PtySize {
    normalize_size(
        if cols == 0 { DEFAULT_COLS } else { cols },
        if rows == 0 { DEFAULT_ROWS } else { rows },
    )
}

fn current_user(auth: &AuthService) -> Result<String, ServiceError> {
    auth.current_user_id().ok_or_else(|| {
        pty_error(
            "authentication_required",
            "Sign in to start a terminal for this repository.",
            false,
        )
    })
}

fn ensure_console_window(window: &WebviewWindow) -> Result<(), ServiceError> {
    if window.label() == "console" {
        Ok(())
    } else {
        Err(pty_error(
            "terminal_forbidden",
            "Terminals can only run in the Exec Console.",
            false,
        ))
    }
}

fn ensure_owner(instance: &PtyInstance, window: &WebviewWindow) -> Result<(), ServiceError> {
    if instance.owner_label == window.label() {
        Ok(())
    } else {
        Err(pty_error(
            "terminal_forbidden",
            "This window does not own that terminal.",
            false,
        ))
    }
}

#[cfg(test)]
fn matches_thread_owner(
    instance_thread_id: &str,
    instance_owner_label: &str,
    instance_user_id: &str,
    thread_id: &str,
    owner_label: &str,
    user_id: &str,
) -> bool {
    instance_thread_id == thread_id
        && instance_owner_label == owner_label
        && instance_user_id == user_id
}

fn validate_cwd(cwd: &str, roots: &[String]) -> Result<PathBuf, ServiceError> {
    if cwd.trim().is_empty() {
        return Err(pty_error(
            "terminal_cwd_missing",
            "Select a repository or thread before opening a terminal.",
            false,
        ));
    }
    let path = Path::new(cwd);
    let canonical = ensure_registered_path(path, roots).map_err(|_| {
        pty_error(
            "terminal_cwd_not_allowed",
            "This terminal can only start inside a registered repository or worktree.",
            false,
        )
        .with_action(SuggestedActionKind::RevealPath, "Reveal repository")
    })?;
    if !canonical.is_dir() {
        return Err(pty_error(
            "terminal_cwd_unavailable",
            "The terminal folder is unavailable. Check that the repository still exists.",
            true,
        ));
    }
    Ok(canonical)
}

fn validate_thread_cwd(
    cwd: &str,
    thread_worktree: &str,
    roots: &[String],
) -> Result<PathBuf, ServiceError> {
    let worktree = validate_cwd(thread_worktree, roots)?;
    let cwd = validate_cwd(cwd, roots)?;
    if !cwd.starts_with(&worktree) {
        return Err(pty_error(
            "terminal_cwd_not_allowed",
            "This terminal can only start inside the active workspace.",
            false,
        ));
    }
    Ok(cwd)
}

/// Signal the process group led by `process_id`.
///
/// See [`terminate_pty`] for why the leader's pid is also the group id here.
#[cfg(unix)]
fn signal_group(process_id: u32, force: bool) {
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    // A negative pid addresses the group, not just the leader.
    unsafe {
        libc::kill(-(process_id as i32), signal);
    }
}

#[cfg(windows)]
fn signal_group(process_id: u32, _force: bool) {
    // Windows has no Unix process group in std. `taskkill /T` is the platform
    // process-tree primitive and is always forceful.
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &process_id.to_string(), "/T", "/F"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

#[cfg(not(any(unix, windows)))]
fn signal_group(_process_id: u32, _force: bool) {}

fn emit_exit(app: &AppHandle, owner_label: &str, id: &str, thread_id: &str, reason: &'static str) {
    let event_name = format!("pty-exit-{id}");
    let _ = app.emit_to(
        owner_label,
        &event_name,
        PtyExitEvent {
            id: id.to_string(),
            thread_id: thread_id.to_string(),
            reason,
        },
    );
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// What a PTY should run once its thread and directory have been validated.
///
/// Shell and agent launches diverge here and nowhere else. Everything after
/// this point - PTY allocation, ownership, the output queue, event names, and
/// teardown - is one code path, so the two kinds of terminal cannot drift apart
/// in the properties that make a terminal safe to close.
enum PtyLaunch {
    /// The person's login shell, which sources their profile itself.
    Shell,
    /// A vendor CLI resolved by `terminal_agents`, spawned directly.
    ///
    /// A direct spawn does not go through a login shell, so it must be handed
    /// the login environment explicitly or the agent's own calls to `git`,
    /// `node`, or `rg` will fail with a truncated `PATH`.
    Agent(ResolvedLaunch),
}

impl PtyLaunch {
    /// Build the command line. Program plus literal argv, never a shell string.
    fn into_command(self, cwd: PathBuf) -> CommandBuilder {
        let mut cmd = match self {
            Self::Shell => CommandBuilder::new(preferred_shell()),
            Self::Agent(launch) => {
                let mut cmd = CommandBuilder::new(launch.program);
                for arg in launch.args {
                    cmd.arg(arg);
                }
                let environment = login_environment();
                for (name, value) in environment.child_variables() {
                    cmd.env(name, value);
                }
                cmd.env("PATH", environment.child_path());
                cmd
            }
        };
        cmd.cwd(cwd);
        #[cfg(not(target_os = "windows"))]
        {
            // Applied last so a captured value can never win: terminal
            // capabilities belong to the PTY being allocated right now.
            cmd.env("TERM", "xterm-256color");
            cmd.env("COLORTERM", "truecolor");
            // zsh paints a reverse-video '%' when command output does not end
            // with a newline. It reads as stray UI chrome in the embedded
            // terminal.
            cmd.env("PROMPT_EOL_MARK", "");
        }
        cmd
    }

    fn spawn_failure(&self) -> ServiceError {
        match self {
            Self::Shell => pty_error(
                "terminal_shell_failed",
                "The shell could not be started. Check your shell configuration and try again.",
                true,
            ),
            Self::Agent(_) => pty_error(
                "terminal_agent_failed",
                "This agent could not be started.",
                true,
            ),
        }
    }
}

/// Validate the caller, thread, and directory that every PTY start requires.
///
/// Both entry points run this. Neither trusts the renderer's view of who is
/// signed in, which thread is active, or which directory is allowed.
fn validate_pty_request(
    id: &str,
    thread_id: &str,
    cwd: Option<&str>,
    store: &Store,
    auth: &AuthService,
) -> Result<(String, PathBuf), ServiceError> {
    if id.trim().is_empty() || id.len() > 128 {
        return Err(pty_error(
            "invalid_terminal_id",
            "The terminal could not be started.",
            false,
        ));
    }

    let user_id = current_user(auth)?;
    let thread = store
        .thread(&user_id, thread_id)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(|| {
            pty_error(
                "terminal_thread_missing",
                "Select an available thread before opening a terminal.",
                false,
            )
        })?;
    if thread.kind != ThreadKind::Repository {
        return Err(pty_error(
            "terminal_thread_missing",
            "Select an available thread before opening a terminal.",
            false,
        ));
    }
    let roots = store
        .registered_roots(&user_id)
        .map_err(|_| ServiceError::internal())?;
    // An agent launch sends no directory at all, so the thread's own worktree is
    // the only candidate. A shell may name a subdirectory, which is still
    // validated against the same registered roots.
    let requested = cwd.unwrap_or(thread.worktree_path.as_str());
    let cwd = validate_thread_cwd(requested, &thread.worktree_path, &roots)?;
    Ok((user_id, cwd))
}

/// Spawn a new interactive shell for one stored thread worktree.
///
/// The caller supplies `id` after it has subscribed to `pty-data-{id}`. This
/// avoids the first-prompt event-loss race that happens when the backend mints
/// an id and starts reading before the webview can listen.
// Tauri command arguments are deserialized independently at this IPC boundary.
#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub fn pty_create(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    thread_id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    state: State<'_, Arc<PtyManager>>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    ensure_console_window(&window)?;
    let (user_id, cwd) = validate_pty_request(&id, &thread_id, Some(cwd.as_str()), &store, &auth)?;
    spawn_pty(
        app,
        window.label().to_string(),
        id,
        thread_id,
        user_id,
        cwd,
        cols,
        rows,
        PtyLaunch::Shell,
        &state,
    )
}

/// Spawn one curated or custom Terminal agent in the active repository thread.
///
/// The renderer names an agent and nothing else. There is deliberately no `cwd`,
/// `program`, `args`, `env`, or `shell` parameter on this command: every one of
/// those is resolved here, from data this process owns, so a compromised or
/// buggy renderer cannot turn a terminal into an arbitrary local execution
/// primitive.
///
/// The launch specification is resolved exactly once, here, and then belongs to
/// this start generation. Editing or disabling the agent afterwards affects the
/// next launch, never this running process.
///
/// **Async on purpose.** Unlike `pty_create`, this path canonicalizes files,
/// scans the login `PATH`, and - on the first agent launch of a session - can
/// wait on the login-environment capture. None of that may run on the UI main
/// thread, so the body runs on a blocking worker. Only the window check, a
/// label comparison, stays on the calling thread.
#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub async fn pty_create_agent(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    thread_id: String,
    agent_id: String,
    cols: u16,
    rows: u16,
    // A first message to start the agent with, for an agent whose vendor
    // documents an interactive prompt form. Native code decides whether it can
    // be placed on the command line and refuses otherwise, so a renderer bug
    // cannot turn a message into an option.
    prompt: Option<String>,
    state: State<'_, Arc<PtyManager>>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
) -> Result<(), ServiceError> {
    ensure_console_window(&window)?;
    let owner_label = window.label().to_string();
    let manager = state.inner().clone();
    let store = store.inner().clone();
    let auth = auth.inner().clone();
    let agents = agents.inner().clone();

    tauri::async_runtime::spawn_blocking(move || {
        let (user_id, cwd) = validate_pty_request(&id, &thread_id, None, &store, &auth)?;
        let launch = agents.resolve_launch(&store, &user_id, &agent_id, prompt.as_deref())?;
        spawn_pty(
            app,
            owner_label,
            id,
            thread_id,
            user_id,
            cwd,
            cols,
            rows,
            PtyLaunch::Agent(launch),
            &manager,
        )
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// Reopen one previously discovered Terminal agent session.
///
/// Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
///
/// The renderer sends a ticket id and nothing else. A ticket is minted by
/// `agent_sessions::agent_session_resume` only after that command has resolved
/// an opaque row token, proved the session file is still the file it was
/// indexed from, and asked the Terminal agent catalog for a program. So this
/// command's whole job is to redeem the ticket and reuse the launch path every
/// other terminal uses.
///
/// The thread comes from the ticket, not from the caller. A resumed session
/// reopens in the working copy it ran in, and letting the renderer name a
/// different one is exactly how a resumed agent would start editing the wrong
/// checkout.
///
/// **Async on purpose.** Redemption is cheap, but validation stats the
/// filesystem and reads the store, and none of that may run on the UI main
/// thread.
#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub async fn pty_create_agent_session(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    ticket_id: String,
    cols: u16,
    rows: u16,
    state: State<'_, Arc<PtyManager>>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    sessions: State<'_, Arc<crate::agent_sessions::AgentSessionService>>,
) -> Result<(), ServiceError> {
    ensure_console_window(&window)?;
    let owner_label = window.label().to_string();
    let manager = state.inner().clone();
    let store = store.inner().clone();
    let auth = auth.inner().clone();
    let sessions = sessions.inner().clone();

    tauri::async_runtime::spawn_blocking(move || {
        // The ticket belongs to the account that minted it. Resolving it
        // against the caller's identity is what stops a ticket from surviving
        // an account switch as a launch the new account never authorized.
        let caller = current_user(&auth)?;
        let ticket = sessions
            .redeem_ticket(&caller, &ticket_id)
            .ok_or_else(unavailable_session)?;

        // Re-validated even though the ticket was issued from validated state:
        // the worktree may have been archived or removed in between, and the
        // thread and directory checks are the ones that own that question.
        let (user_id, cwd) = validate_pty_request(&id, &ticket.thread_id, None, &store, &auth)?;

        // One live terminal per provider session, enforced here rather than by
        // the renderer's tab list. Two processes appending to one provider
        // session file is corruption, and a ticket is deliberately reusable so
        // that a respawned tab starts the same session - which is exactly what
        // would otherwise allow two of them at once.
        let liveness = manager.clone();
        let is_live = move |holder: &str| liveness.is_live(holder);
        if sessions
            .claim_terminal_session(&ticket, &id, &is_live)
            .is_err()
        {
            return Err(pty_error(
                "terminal_session_in_use",
                "This session is already open in another terminal.",
                false,
            ));
        }

        let started = spawn_pty(
            app,
            owner_label,
            id.clone(),
            ticket.thread_id.clone(),
            user_id,
            cwd,
            cols,
            rows,
            PtyLaunch::Agent(ticket.launch.clone()),
            &manager,
        );
        if started.is_err() {
            // A claim that never became a process must not hold the session.
            sessions.release_terminal_session(&id);
        }
        started
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

fn unavailable_session() -> ServiceError {
    pty_error(
        "terminal_session_unavailable",
        "This session is no longer available.",
        false,
    )
}

/// Allocate the PTY, register it, and start the reader and emitter threads.
///
/// Everything below this line is identical for a shell and for an agent.
#[allow(clippy::too_many_arguments)]
fn spawn_pty(
    app: AppHandle,
    owner_label: String,
    id: String,
    thread_id: String,
    user_id: String,
    cwd: PathBuf,
    cols: u16,
    rows: u16,
    launch: PtyLaunch,
    manager: &Arc<PtyManager>,
) -> Result<(), ServiceError> {
    {
        let ptys = ptys(manager)?;
        if ptys.contains_key(&id) {
            return Err(pty_error(
                "terminal_exists",
                "This terminal is already running.",
                false,
            ));
        }
    }

    let pty_system = native_pty_system();
    let pair = pty_system.openpty(initial_size(cols, rows)).map_err(|_| {
        pty_error(
            "terminal_unavailable",
            "The terminal service is unavailable on this system.",
            true,
        )
    })?;

    let spawn_failure = launch.spawn_failure();
    let cmd = launch.into_command(cwd);
    let child = pair.slave.spawn_command(cmd).map_err(|_| spawn_failure)?;
    let writer = Arc::new(Mutex::new(pair.master.take_writer().map_err(|_| {
        pty_error(
            "terminal_unavailable",
            "The terminal input stream is unavailable.",
            true,
        )
    })?));
    let mut reader = pair.master.try_clone_reader().map_err(|_| {
        pty_error(
            "terminal_unavailable",
            "The terminal output stream is unavailable.",
            true,
        )
    })?;

    {
        let mut ptys = ptys(manager)?;
        if ptys.contains_key(&id) {
            let mut child = child;
            let _ = child.kill();
            return Err(pty_error(
                "terminal_exists",
                "This terminal is already running.",
                false,
            ));
        }
        ptys.insert(
            id.clone(),
            PtyInstance {
                writer: writer.clone(),
                child,
                master: pair.master,
                owner_label: owner_label.clone(),
                user_id,
                thread_id: thread_id.clone(),
            },
        );
    }

    let (sender, receiver) = sync_channel::<Vec<u8>>(OUTPUT_QUEUE_CHUNKS);
    let read_id = id.clone();
    let read_app = app.clone();
    let read_owner = owner_label.clone();
    let read_thread_id = thread_id.clone();
    let read_manager = manager.clone();
    let _ = std::thread::Builder::new()
        .name(format!("pty-reader-{read_id}"))
        .spawn(move || {
            let mut buf = vec![0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if sender.send(buf[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            if let Ok(mut ptys) = read_manager.ptys.lock() {
                ptys.remove(&read_id);
            }
            emit_exit(&read_app, &read_owner, &read_id, &read_thread_id, "eof");
        });

    let emit_id = id.clone();
    let event_name = format!("pty-data-{emit_id}");
    let _ = std::thread::Builder::new()
        .name(format!("pty-emitter-{emit_id}"))
        .spawn(move || {
            let mut pending = Vec::<u8>::with_capacity(MAX_EVENT_BYTES);
            loop {
                match receiver.recv_timeout(COALESCE_WINDOW) {
                    Ok(chunk) => {
                        pending.extend_from_slice(&chunk);
                        while pending.len() >= MAX_EVENT_BYTES {
                            let tail = pending.split_off(MAX_EVENT_BYTES);
                            let encoded = STANDARD.encode(&pending);
                            let _ = app.emit_to(&owner_label, &event_name, encoded);
                            pending = tail;
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        if !pending.is_empty() {
                            let encoded = STANDARD.encode(&pending);
                            let _ = app.emit_to(&owner_label, &event_name, encoded);
                            pending.clear();
                        }
                    }
                    Err(RecvTimeoutError::Disconnected) => {
                        if !pending.is_empty() {
                            let encoded = STANDARD.encode(&pending);
                            let _ = app.emit_to(&owner_label, &event_name, encoded);
                        }
                        break;
                    }
                }
            }
        });

    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn pty_write(
    window: WebviewWindow,
    id: String,
    data: String,
    state: State<'_, Arc<PtyManager>>,
) -> Result<(), ServiceError> {
    if data.is_empty() {
        return Ok(());
    }
    let writer: Arc<Mutex<Box<dyn Write + Send>>> = {
        let ptys = ptys(&state)?;
        let instance = ptys.get(&id).ok_or_else(|| {
            pty_error(
                "terminal_not_found",
                "This terminal is no longer running.",
                true,
            )
        })?;
        ensure_owner(instance, &window)?;
        instance.writer.clone()
    };
    let mut guard = writer.lock().map_err(|_| ServiceError::internal())?;
    guard.write_all(data.as_bytes()).map_err(|_| {
        pty_error(
            "terminal_write_failed",
            "Input could not be sent to the terminal.",
            true,
        )
    })
}

/// Type a composed Agent sessions handover into a Terminal agent.
///
/// Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
///
/// The split of responsibility is the point. The renderer owns *when*: it has
/// already waited for the process to be live and for its interface to stop
/// painting, and it re-checks the wire either side of this call. Native code
/// owns *what*: the handover names the location of somebody's prior session, so
/// it is redeemed here from a single-use ticket rather than carried through
/// JavaScript and handed back.
///
/// The submit key is deliberately not sent here. Keeping Enter with the caller
/// preserves the existing contract, where the wire is checked once more between
/// the text landing in the input box and the message being submitted.
#[tauri::command(rename_all = "snake_case")]
pub fn pty_write_agent_prompt(
    window: WebviewWindow,
    id: String,
    ticket_id: String,
    state: State<'_, Arc<PtyManager>>,
    auth: State<'_, Arc<AuthService>>,
    sessions: State<'_, Arc<crate::agent_sessions::AgentSessionService>>,
) -> Result<(), ServiceError> {
    let user_id = current_user(&auth)?;
    let ticket = sessions
        .take_continuation(&user_id, &ticket_id)
        .ok_or_else(|| {
            pty_error(
                "continuation_unavailable",
                "This session could not be continued. Try again.",
                false,
            )
        })?;
    // A handover composed for a chat agent must not be typed into a terminal,
    // and one composed for a different terminal agent must not be typed into
    // this one. Either would hand a prior session to an agent nobody chose.
    if !matches!(
        ticket.destination,
        crate::agent_sessions::ContinuationDestination::Terminal(_)
    ) {
        return Err(pty_error(
            "continuation_unavailable",
            "This session could not be continued. Try again.",
            false,
        ));
    }

    pty_write(
        window,
        id,
        terminal_prompt_keystrokes(&ticket.prompt),
        state,
    )
}

/// The keystrokes for a prompt: exactly the characters a person would type.
///
/// Mirrors `ui/console/terminal-prompt.ts`, and for the same two reasons. A
/// terminal has no concept of a message: control bytes are commands to the
/// program rather than text, and a newline is Enter, which submits. A multi-line
/// prompt typed literally would submit its first line and leave the rest
/// half-typed, so every run of control characters collapses to one space and the
/// whole handover arrives as a single message.
fn terminal_prompt_keystrokes(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut pending_space = false;
    for character in text.chars() {
        if character.is_control() || character == ' ' {
            pending_space = !out.is_empty();
            continue;
        }
        if pending_space {
            out.push(' ');
            pending_space = false;
        }
        out.push(character);
    }
    out
}

#[tauri::command(rename_all = "snake_case")]
pub fn pty_resize(
    window: WebviewWindow,
    id: String,
    cols: u16,
    rows: u16,
    state: State<'_, Arc<PtyManager>>,
) -> Result<(), ServiceError> {
    let ptys = ptys(&state)?;
    match ptys.get(&id) {
        Some(instance) => {
            ensure_owner(instance, &window)?;
            instance.master.resize(normalize_size(cols, rows))
        }
        .map_err(|_| {
            pty_error(
                "terminal_resize_failed",
                "The terminal size could not be updated.",
                true,
            )
        }),
        None => Err(pty_error(
            "terminal_not_found",
            "This terminal is no longer running.",
            true,
        )),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub fn pty_close(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    state: State<'_, Arc<PtyManager>>,
) -> Result<(), ServiceError> {
    let mut ptys = ptys(&state)?;
    if let Some(instance) = ptys.get(&id) {
        ensure_owner(instance, &window)?;
    }
    if let Some(mut instance) = ptys.remove(&id) {
        emit_exit(
            &app,
            &instance.owner_label,
            &id,
            &instance.thread_id,
            "closed",
        );
        // One termination path for every caller. This used to be a bare
        // `child.kill()` whose failure was discarded, so closing a tab could
        // leave a live agent holding the worktree with nothing recording it.
        if let Err(error) = terminate_pty(&mut instance) {
            eprintln!("[pty] close did not confirm termination: {}", error.code);
        }
    }
    Ok(())
}

/// Kill all terminals owned by this Console window for one worktree.
///
/// Instances are removed while holding the map lock, then terminated after the
/// lock is dropped. The reader threads can therefore observe EOF without ever
/// waiting behind a potentially slow child termination.
#[tauri::command(rename_all = "snake_case")]
pub fn pty_close_thread(
    app: AppHandle,
    window: WebviewWindow,
    thread_id: String,
    state: State<'_, Arc<PtyManager>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    ensure_console_window(&window)?;
    let owner_label = window.label();
    let user_id = current_user(&auth)?;
    close_thread_ptys(app, state.inner(), &user_id, &thread_id, Some(owner_label))
}

/// Terminate every terminal for one owned worktree, regardless of which Console
/// window created it. Native archive owns this cleanup because renderer teardown
/// cannot run after a window crash or a concurrent archive request.
pub(crate) fn close_thread_ptys_for_archive(
    app: AppHandle,
    manager: &PtyManager,
    user_id: &str,
    thread_id: &str,
) -> Result<(), ServiceError> {
    close_thread_ptys(app, manager, user_id, thread_id, None)
}

fn close_thread_ptys(
    app: AppHandle,
    manager: &PtyManager,
    user_id: &str,
    thread_id: &str,
    owner_label: Option<&str>,
) -> Result<(), ServiceError> {
    let instances = {
        let mut ptys = manager.ptys.lock().map_err(|_| ServiceError::internal())?;
        let ids = ptys
            .iter()
            .filter(|(_, instance)| {
                instance.thread_id == thread_id
                    && instance.user_id == user_id
                    && owner_label.is_none_or(|label| instance.owner_label == label)
            })
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>();
        ids.into_iter()
            .filter_map(|id| ptys.remove(&id).map(|instance| (id, instance)))
            .collect::<Vec<_>>()
    };

    let mut failures = Vec::new();
    for (id, mut instance) in instances {
        if let Err(_error) = terminate_pty(&mut instance) {
            failures.push((id, instance));
            continue;
        }
        emit_exit(
            &app,
            &instance.owner_label,
            &id,
            &instance.thread_id,
            "closed",
        );
    }
    if !failures.is_empty() {
        let mut ptys = manager.ptys.lock().map_err(|_| ServiceError::internal())?;
        for (id, instance) in failures {
            ptys.insert(id, instance);
        }
        return Err(pty_error(
            "terminal_still_running",
            "An active terminal could not be stopped. Try again.",
            true,
        ));
    }
    Ok(())
}

/// Terminate one PTY and prove it is gone, or say so.
///
/// The single termination path for tab close, thread archive, repository
/// delete, and application exit. Having four callers with three different
/// escalation policies is how a coding agent survives the UI that owned it.
///
/// ## Why the process group matters
///
/// A coding agent forks: `git`, `node`, a language server, a test run. Killing
/// only the direct child leaves those orphaned, still holding file handles in a
/// worktree Exec may be about to archive or delete.
///
/// `portable_pty` puts the child in its own session on Unix (it calls `setsid`
/// and claims the slave as its controlling terminal), so the child's pid is
/// also its process-group id and a negative-pid signal reaches every descendant
/// that has not deliberately left the group. The group signal is attempted
/// first and the direct-child kill remains as the fallback, so the escalation
/// is still correct on a platform where that assumption does not hold.
///
/// ## Escalation
///
/// ```text
/// SIGTERM to the group   -> reap within the deadline?  done
///        |
///        v
/// kill the direct child  -> reap within the deadline?  done
///        |
///        v
/// SIGKILL to the group   -> reap within the deadline?  done
///        |
///        v
/// report terminal_still_running and keep the handle for a retry
/// ```
///
/// Bounded at every step, idempotent, and safe to call twice: a process that is
/// already reaped returns `Ok` on the first `try_wait`.
fn terminate_pty(instance: &mut PtyInstance) -> Result<(), ServiceError> {
    if matches!(instance.child.try_wait(), Ok(Some(_))) {
        return Ok(());
    }

    let process_id = instance.child.process_id();

    // Ask politely first. A vendor CLI given SIGTERM flushes state and removes
    // its own lock files; SIGKILL as a first move leaves that mess behind.
    if let Some(process_id) = process_id {
        signal_group(process_id, false);
        if reap_within(instance, TERMINATION_GRACE) {
            return Ok(());
        }
    }

    let killed = instance.child.kill().is_ok();
    if killed && reap_within(instance, TERMINATION_WAIT_BOUND) {
        return Ok(());
    }

    if let Some(process_id) = process_id {
        signal_group(process_id, true);
        if reap_within(instance, TERMINATION_WAIT_BOUND) {
            return Ok(());
        }
    }

    Err(pty_error(
        "terminal_still_running",
        "An active terminal could not be stopped. Try again.",
        true,
    ))
}

/// Poll for exit until `bound` elapses. `true` means the child is reaped.
fn reap_within(instance: &mut PtyInstance, bound: Duration) -> bool {
    let deadline = Instant::now() + bound;
    loop {
        match instance.child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(TERMINATION_POLL),
            Ok(None) => return false,
            // A handle that cannot be queried will never confirm anything.
            // Escalating is the only useful response.
            Err(_) => return false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_zero_initial_size() {
        let size = initial_size(0, 0);
        assert_eq!(size.cols, DEFAULT_COLS);
        assert_eq!(size.rows, DEFAULT_ROWS);
    }

    #[test]
    fn clamps_resize_size() {
        let size = normalize_size(0, 0);
        assert_eq!(size.cols, MIN_COLS);
        assert_eq!(size.rows, MIN_ROWS);
    }

    #[test]
    fn rejects_empty_cwd() {
        let error = validate_cwd("", &[]).unwrap_err();
        assert_eq!(error.code, "terminal_cwd_missing");
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn ignores_relative_shell_paths() {
        assert!(!shell_is_usable("zsh"));
    }

    #[test]
    fn thread_close_requires_matching_thread_window_and_user() {
        assert!(matches_thread_owner(
            "thread-a", "console", "user-a", "thread-a", "console", "user-a",
        ));
        assert!(!matches_thread_owner(
            "thread-a", "console", "user-a", "thread-b", "console", "user-a",
        ));
        assert!(!matches_thread_owner(
            "thread-a",
            "console",
            "user-a",
            "thread-a",
            "other-window",
            "user-a",
        ));
        assert!(!matches_thread_owner(
            "thread-a", "console", "user-a", "thread-a", "console", "user-b",
        ));
    }
}
