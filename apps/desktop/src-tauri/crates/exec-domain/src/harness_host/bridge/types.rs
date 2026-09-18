use super::*;

use crate::harness_host::deadlines;

/// How long to wait for the host's `ready` line.
///
/// The Harness Host only loads pack metadata at boot -- it does not probe vendor
/// CLIs until an inventory refresh -- so this is much tighter than the legacy
/// Voice Input Host's 15 s. A slower boot than this is a wedge, not a slow disk.
///
/// Sourced from the generated deadline policy so the renderer's client deadline
/// provably sits above every bound this process enforces.
pub(super) const HANDSHAKE_TIMEOUT: Duration = deadlines::HARNESS_HANDSHAKE_BOUND;

/// Grace between the polite `shutdown` frame and killing the process group.
pub(super) const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);

/// How long a request may wait for its correlated response.
///
/// Creating a native session can involve a vendor CLI cold start, so this is
/// generous. It exists so a vendor that never answers surfaces as a timeout the
/// user can retry rather than a spinner that never resolves.
///
/// Sourced from the generated deadline policy; see `deadlines.generated.rs`.
pub(super) const REQUEST_TIMEOUT: Duration = deadlines::HARNESS_BRIDGE_REQUEST_BOUND;

pub(super) const NORMAL_QUEUE_CAPACITY: usize = 64;
pub(super) const PRIORITY_QUEUE_CAPACITY: usize = 16;
pub(super) const WRITER_STALL_TIMEOUT: Duration = Duration::from_secs(5);

pub(super) const WRITER_LIMITS: WriterLimits = WriterLimits {
    normal_capacity: NORMAL_QUEUE_CAPACITY,
    priority_capacity: PRIORITY_QUEUE_CAPACITY,
    log_tag: "harness-host",
};

/// The Harness Host has no latest-value-wins traffic: every request is a distinct
/// instruction, and coalescing two of them would silently drop user intent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NoCoalescing {}

pub(super) type HostWriter = NdjsonWriter<NoCoalescing>;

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
        /// The offending event's id, so a quarantine can be traced to the exact
        /// event that tripped it. Content-free.
        event_id: Option<String>,
        /// Bounded, content-free structural detail, interpreted by category
        /// (for a persistence fault, the ledger's own reason).
        detail: Option<String>,
        /// How the bridge must route this fault (recover, fail turn, or
        /// quarantine). Typed at the source so routing never parses `detail`.
        scope: crate::harness_host::runtime::SessionFaultScope,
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
    ///
    /// The diagnostic is recorded on the turn so the quarantine is diagnosable
    /// after the fact rather than only visible in a stderr no one keeps.
    fn quarantine(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        diagnostic: crate::store::ledger::QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError>;
    /// Durably settle one turn as failed while preserving the conversation and binding.
    fn fail_turn(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        diagnostic: crate::store::ledger::QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError>;
    /// Check whether a turn is eligible for native reconciliation and mark it as catching up.
    fn begin_reconcile_turn(
        &self,
        session_id: &str,
        exec_turn_id: &str,
    ) -> Result<bool, ObserveError>;
    /// Durably finish native reconciliation: mark finalizing on success, or settle turn failed on failure.
    fn finish_reconcile_turn(
        &self,
        session_id: &str,
        exec_turn_id: &str,
        succeeded: bool,
        diagnostic: crate::store::ledger::QuarantineDiagnostic<'_>,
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

pub(super) type PendingMap =
    HashMap<String, oneshot::Sender<Result<HarnessResponse, HarnessFailure>>>;
