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
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;

use crate::common::ndjson::{NdjsonWriter, OutboundFrame, WriteAcceptance, WriterLimits};
use crate::operation::process::{ChildProcessRegistry, TrackedChildGroup};

use super::protocol::{
    self, host, is_priority, HarnessEventEnvelope, HarnessFailure, HarnessHostToHost,
    HarnessRequest, HarnessResponse, HostToHarnessHost, SequenceGuard, HARNESS_PROTOCOL_VERSION,
};

mod content;
mod discovery;
mod durable_ready;
mod events;
mod ingress;
mod lifecycle;
mod request;
mod retirement;
#[cfg(any(test, feature = "test-support"))]
mod scripted_test_support;
mod shared;
mod termination;
mod transport;
mod types;
mod wire;
#[cfg(any(test, feature = "test-support"))]
pub(crate) use scripted_test_support::scripted_recording_bridge;
#[cfg(feature = "test-support")]
pub(crate) use scripted_test_support::scripted_recording_bridge_with_efforts;
#[cfg(test)]
pub(crate) use scripted_test_support::{scripted_ready_bridge, scripted_response_bridge};

pub use discovery::resolve_core_root;
pub use lifecycle::HarnessHostBridge;
#[cfg(test)]
pub(crate) use termination::StopFacts;
pub(crate) use termination::{StopProof, StopWitness};
#[cfg(test)]
pub(crate) use tests::bridge_with_attached_session;
#[allow(unused_imports)]
pub use types::{
    BridgeCounters, EventObserver, HarnessHostLaunchConfig, HostReady, NoCoalescing, ObserveError,
    RequestError,
};

use content::{content_owner, ContentJob, ContentWorker};
use shared::Shared;
use transport::{forward_stderr, handshake, kill_tree, spawn_reader, spawn_writer_watchdog};
use types::{
    HostWriter, PendingMap, HANDSHAKE_TIMEOUT, REQUEST_TIMEOUT, SHUTDOWN_GRACE, WRITER_LIMITS,
    WRITER_STALL_TIMEOUT,
};
use wire::{encode, quarantinable_session_id, request_label, request_turn_owner};

#[cfg(test)]
mod tests;
