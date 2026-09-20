//! Typed process controls for a supervised worker.
//!
//! The domain never signs or interprets the capability. Its job is only to
//! carry the fixed launch values to the already-owned process boundary.

use crate::reliability::ServiceError;

/// Values the Harness Host and PTY launchers may expose to one worker process.
#[derive(Clone, Debug)]
pub struct WorkerDelegationEnvironment {
    pub capability: String,
    pub daemon_endpoint: String,
    pub execctl_directory: Option<String>,
    /// `Some` for a delegated worker, `None` for a chat a person opened.
    ///
    /// The capability proves a chat may talk to execd. It does not say which
    /// end of the delegation the chat sits on, and a worker addressed as an
    /// orchestrator is never told how to return its result.
    pub worker: Option<WorkerDelegationIdentity>,
}

/// Who a worker is, in the terms its own control commands require.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkerDelegationIdentity {
    pub worker_id: String,
    pub generation: i64,
}

/// Durable scope known only after worker admission succeeds.
#[derive(Clone, Debug)]
pub struct WorkerDelegationRequest {
    pub user_id: String,
    pub worker_id: String,
    pub generation: i64,
    pub run_id: String,
    pub thread_id: String,
    pub parent_conversation_id: String,
    pub conversation_id: Option<String>,
    /// Existing planner capability is the sole M8 recursive-delegation grant.
    pub may_delegate: bool,
}

/// Daemon-owned authority used immediately before a worker process is started.
///
/// Desktop-only callers pass `None`; the daemon passes an issuer. The trait
/// intentionally has no general environment API and no principal setter.
pub trait WorkerDelegationIssuer: Send + Sync {
    fn issue(
        &self,
        request: WorkerDelegationRequest,
    ) -> Result<WorkerDelegationEnvironment, ServiceError>;

    fn revoke(&self, worker_id: &str, generation: i64);
}
