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
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State, WebviewWindow};

use crate::auth::AuthService;
use crate::fs::ensure_registered_path;
use crate::reliability::{ServiceError, SuggestedActionKind};
use crate::store::{Store, ThreadKind};

const MIN_COLS: u16 = 2;
const MIN_ROWS: u16 = 1;
const DEFAULT_COLS: u16 = 80;
const DEFAULT_ROWS: u16 = 24;
const MAX_EVENT_BYTES: usize = 64 * 1024;
const OUTPUT_QUEUE_CHUNKS: usize = 256;
const COALESCE_WINDOW: Duration = Duration::from_millis(8);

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
            let _ = instance.child.kill();
        }
    }
}

fn ptys<'a>(
    state: &'a State<'_, Arc<PtyManager>>,
) -> Result<MutexGuard<'a, HashMap<String, PtyInstance>>, ServiceError> {
    state.ptys.lock().map_err(|_| ServiceError::internal())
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
    cols: u16,
    rows: u16,
    state: State<'_, Arc<PtyManager>>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    ensure_console_window(&window)?;
    if id.trim().is_empty() || id.len() > 128 {
        return Err(pty_error(
            "invalid_terminal_id",
            "The terminal could not be started.",
            false,
        ));
    }

    let user_id = current_user(&auth)?;
    let thread = store
        .thread(&user_id, &thread_id)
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
    let cwd = validate_cwd(&thread.worktree_path, &roots)?;
    let owner_label = window.label().to_string();

    {
        let ptys = ptys(&state)?;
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

    let mut cmd = CommandBuilder::new(preferred_shell());
    cmd.cwd(cwd);
    #[cfg(not(target_os = "windows"))]
    {
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        // zsh paints a reverse-video '%' when command output does not end with
        // a newline. It reads as stray UI chrome in the embedded terminal.
        cmd.env("PROMPT_EOL_MARK", "");
    }

    let child = pair.slave.spawn_command(cmd).map_err(|_| {
        pty_error(
            "terminal_shell_failed",
            "The shell could not be started. Check your shell configuration and try again.",
            true,
        )
    })?;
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
        let mut ptys = ptys(&state)?;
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
                thread_id: thread_id.clone(),
            },
        );
    }

    let (sender, receiver) = sync_channel::<Vec<u8>>(OUTPUT_QUEUE_CHUNKS);
    let read_id = id.clone();
    let read_app = app.clone();
    let read_owner = owner_label.clone();
    let read_thread_id = thread_id.clone();
    let read_manager = state.inner().clone();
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
        let _ = instance.child.kill();
    }
    Ok(())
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
}
