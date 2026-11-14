//! Canvas session ownership types (contracts 12.4.1 and 12.4.2): requests, ports, phases, errors.
//! The binding, cleanup ledger and the never-enqueued guard live in `canvas_binding.rs`.

use std::sync::atomic::AtomicBool;

use super::*;
use crate::auth_session::AccountLease;

/// One agent Canvas v1 may support, and whether its per-session scoped MCP integration is verified in Core.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CanvasHarnessSupport {
    pub id: &'static str,
    pub verified: bool,
}

/// The single eligibility table (contracts 12.5). A harness is offered only while `verified` is true.
/// Enabling a row requires its scoped adapter evidence. Pi's Core-owned MCP client verifies the
/// Canvas-only catalog before its extension acknowledges registration. Antigravity
/// carries the per-run token in the child environment only
/// (contracts 12.5, packages/core `canvasBatchSession.ts`); a CLI that denies the tools fails visibly.
pub const CANVAS_HARNESS_SUPPORT: [CanvasHarnessSupport; 12] = [
    CanvasHarnessSupport {
        id: "codex",
        verified: true,
    },
    CanvasHarnessSupport {
        id: "claude_code",
        verified: true,
    },
    CanvasHarnessSupport {
        id: "copilot",
        verified: true,
    },
    CanvasHarnessSupport {
        id: "kimi_code",
        verified: true,
    },
    CanvasHarnessSupport {
        id: "grok_build",
        verified: true,
    },
    CanvasHarnessSupport {
        id: "opencode",
        verified: true,
    },
    CanvasHarnessSupport {
        id: "antigravity_cli",
        verified: true,
    },
    CanvasHarnessSupport {
        id: "cursor",
        verified: true,
    },
    CanvasHarnessSupport {
        id: "muse_code",
        verified: true,
    },
    CanvasHarnessSupport {
        id: "hermes",
        verified: true,
    },
    CanvasHarnessSupport {
        id: "omp",
        verified: true,
    },
    CanvasHarnessSupport {
        id: "pi",
        verified: true,
    },
];

pub fn canvas_harness_verified(harness_id: &str) -> bool {
    CANVAS_HARNESS_SUPPORT
        .iter()
        .any(|row| row.id == harness_id && row.verified)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CanvasMcpGrantRequest {
    pub account: AccountLease,
    pub thread_id: String,
    pub project_id: String,
    pub run_id: String,
    pub harness_session_id: String,
}

pub trait CanvasMcpCapabilityPort: Send + Sync {
    /// The plaintext capability, returned once. It never enters a slot, an event or a log.
    fn issue(&self, request: CanvasMcpGrantRequest) -> Result<String, ServiceError>;
    /// Idempotent and cheap; every close attempt calls it.
    fn revoke_session(&self, harness_session_id: &str);
}

/// A runtime without a Canvas registry refuses to issue.
pub struct NoCanvasMcp;

impl CanvasMcpCapabilityPort for NoCanvasMcp {
    fn issue(&self, _: CanvasMcpGrantRequest) -> Result<String, ServiceError> {
        Err(canvas_eligibility_error())
    }

    fn revoke_session(&self, _: &str) {}
}

/// Called by the startup owner immediately before every create dispatch and again before readiness
/// is returned. The daemon supplies native-connection plus current-account checks. It must not block
/// on locks or the network.
pub type CanvasEffectGate = Arc<dyn Fn() -> Result<(), ServiceError> + Send + Sync>;

/// The transport's own cancellation flag plus the startup deadline.
#[derive(Clone, Debug)]
pub struct CanvasStartControl {
    cancelled: Arc<AtomicBool>,
    deadline: Instant,
}

impl CanvasStartControl {
    /// Wraps the TRANSPORT's own flag, so a connection teardown cancels the start.
    pub fn shared(cancelled: Arc<AtomicBool>, deadline: Instant) -> Self {
        Self {
            cancelled,
            deadline,
        }
    }

    /// Owns a fresh flag (tests and non-stream callers).
    pub fn new(deadline: Instant) -> Self {
        Self::shared(Arc::new(AtomicBool::new(false)), deadline)
    }

    /// Atomic store only.
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn is_live(&self) -> bool {
        !self.cancelled.load(Ordering::SeqCst) && Instant::now() < self.deadline
    }

    pub fn remaining(&self) -> Duration {
        self.deadline.saturating_duration_since(Instant::now())
    }

    pub fn same_owner(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.cancelled, &other.cancelled)
    }
}

#[derive(Clone)]
pub enum CanvasPhase {
    /// Live only while THIS control is live.
    Starting(CanvasStartControl),
    /// `session.ready` was promoted on the exact bridge in `CanvasBinding.bridge`.
    Ready,
    /// The grant is invalid; capacity and the singleton stay occupied.
    Closing,
}

impl std::fmt::Debug for CanvasPhase {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Starting(_) => "Starting",
            Self::Ready => "Ready",
            Self::Closing => "Closing",
        })
    }
}

impl PartialEq for CanvasPhase {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Starting(left), Self::Starting(right)) => left.same_owner(right),
            (Self::Ready, Self::Ready) | (Self::Closing, Self::Closing) => true,
            _ => false,
        }
    }
}

impl Eq for CanvasPhase {}

/// The identity of one retained slot, as native captured it at reservation. `account_epoch` is that
/// CAPTURED epoch; it is never the current lease epoch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanvasRetained {
    pub user_id: String,
    pub account_epoch: u64,
    pub thread_id: String,
    pub project_id: String,
    pub run_id: String,
    pub session_id: String,
}

pub(crate) fn canvas_owner_id(project_id: &str) -> String {
    format!("canvas:{project_id}")
}

pub(crate) fn canvas_eligibility_error() -> ServiceError {
    ServiceError::new(
        "unsupported_capability",
        "Canvas is not available for this agent yet. Choose another agent.",
        false,
    )
}

pub(crate) fn require_canvas_eligible(harness_id: &str) -> Result<(), ServiceError> {
    if canvas_harness_verified(harness_id) {
        Ok(())
    } else {
        Err(canvas_eligibility_error())
    }
}

pub(crate) fn canvas_unavailable() -> ServiceError {
    ServiceError::new(
        "scoped_session_unavailable",
        "This scoped session is no longer available.",
        false,
    )
}
