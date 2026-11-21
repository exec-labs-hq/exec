//! Portable PTY process ownership and owner-scoped stream delivery.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD, Engine};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::Serialize;

use crate::common::login_env::login_environment;
use crate::reliability::ServiceError;
use crate::{AppContext, EventScope, EventSink, SubscriberId};

mod browser_mcp;
mod browser_mcp_config;
#[cfg(test)]
mod browser_mcp_config_tests;
mod browser_mcp_fs;
mod droid_process;
mod events;
#[cfg(unix)]
mod hermes_mcp;
mod launch;
mod legacy_native_mcp;
mod manager;
mod native_mcp_launch;
mod opencode_mcp;
pub mod operations;
mod output;
#[cfg(unix)]
mod prime_mcp;
mod process;
mod process_identity;
mod spawn;
mod terminal_agent_observer;
mod tool_grants;
mod vibe_mcp;
pub use tool_grants::{TerminalToolGrant, TerminalToolGrants, TerminalToolScope};
mod user_mcp;
mod validation;
pub use user_mcp::TerminalUserMcp;
mod worker;

use events::emit_exit;
#[cfg(all(test, not(target_os = "windows")))]
use launch::shell_is_usable;
#[cfg(test)]
use manager::matches_thread_owner;
use manager::{ensure_owner, ptys, PtyInstance};
use output::Output;
use process::terminate_pty;
#[cfg(test)]
use spawn::reap_after_reader_eof;
use validation::validate_thread_worktree;

pub use launch::PtyLaunch;
pub use manager::PtyManager;
pub use spawn::{spawn_pty, PtyObserver};
pub use terminal_agent_observer::TerminalAgentObserver;
pub use worker::{
    spawn_supervised_worker, spawn_supervised_worker_with_context, WorkerLaunchContext,
};

pub const DEFAULT_COLS: u16 = 80;
pub const DEFAULT_ROWS: u16 = 24;

const MIN_COLS: u16 = 2;
const MIN_ROWS: u16 = 1;
const MAX_EVENT_BYTES: usize = 64 * 1024;
const OUTPUT_QUEUE_CHUNKS: usize = 256;
/// How much recent output a terminal remembers for a window that joins it. Bounded per terminal.
const OUTPUT_RING_BYTES: usize = 256 * 1024;
const COALESCE_WINDOW: Duration = Duration::from_millis(8);
const TERMINATION_WAIT_BOUND: Duration = Duration::from_secs(5);
const TERMINATION_GRACE: Duration = Duration::from_millis(400);
const TERMINATION_POLL: Duration = Duration::from_millis(25);

pub fn pty_error(
    code: impl Into<String>,
    message: impl Into<String>,
    retryable: bool,
) -> ServiceError {
    ServiceError::new(code, message, retryable)
}

pub fn normalize_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.max(MIN_COLS),
        rows: rows.max(MIN_ROWS),
        pixel_width: 0,
        pixel_height: 0,
    }
}

pub fn initial_size(cols: u16, rows: u16) -> PtySize {
    normalize_size(
        if cols == 0 { DEFAULT_COLS } else { cols },
        if rows == 0 { DEFAULT_ROWS } else { rows },
    )
}

#[cfg(test)]
mod tests;
#[cfg(all(test, unix))]
mod workspace_registration_tests;

#[cfg(test)]
mod stop_boundary_tests;

#[cfg(all(test, unix))]
mod sync_tests;

#[cfg(all(test, unix))]
mod group_stop_tests;
