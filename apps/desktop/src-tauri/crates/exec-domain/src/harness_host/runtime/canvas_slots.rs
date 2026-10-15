//! The slot operations of the Canvas opening order (contracts 12.4.1 and 12.4.2): insert, commit,
//! abort and cleanup. `canvas_open.rs` owns the order itself.

use super::canvas_binding::{CanvasBinding, CleanupLedger};
use super::canvas_cleanup::CanvasSlotFacts;
use super::canvas_control::close_canvas_session_bounded;
use super::canvas_open::CanvasOpenRequest;
use super::canvas_types::{
    canvas_owner_id, CanvasMcpGrantRequest, CanvasPhase, CanvasRetained, CanvasStartControl,
};
use super::*;

/// A late ready (or any failure after the enqueue) is closed once under this bound.
pub(super) const LATE_CLOSE_BOUND: Duration = Duration::from_secs(5);

pub(super) fn start_timeout() -> ServiceError {
    ServiceError::new(
        "canvas_start_timeout",
        "The coding agent did not start in time. Try again.",
        true,
    )
}

pub(super) fn harness_unavailable() -> ServiceError {
    ServiceError::new(
        "harness_unavailable",
        "Coding agents are unavailable right now.",
        true,
    )
}

/// What the startup owner needs; the capability secret is deliberately not part of it.
pub(super) struct Start {
    pub(super) request: CanvasOpenRequest,
    pub(super) session_id: String,
    pub(super) ledger: Arc<CleanupLedger>,
}

impl Start {
    pub(super) fn grant(&self) -> CanvasMcpGrantRequest {
        CanvasMcpGrantRequest {
            account: self.request.account.clone(),
            thread_id: self.request.thread_id.clone(),
            project_id: self.request.project_id.clone(),
            run_id: self.request.run_id.clone(),
            harness_session_id: self.session_id.clone(),
        }
    }

    pub(super) fn retained(&self) -> CanvasRetained {
        CanvasRetained {
            user_id: self.request.account.user_id.clone(),
            account_epoch: self.request.account.epoch,
            thread_id: self.request.thread_id.clone(),
            project_id: self.request.project_id.clone(),
            run_id: self.request.run_id.clone(),
            session_id: self.session_id.clone(),
        }
    }
}

impl HarnessHostRuntime {
    /// Capacity and singleton are decided in the same lock that admits the slot. A `Closing` Canvas slot
    /// still occupies its project.
    pub(super) fn insert_starting_canvas_slot(
        &self,
        request: &CanvasOpenRequest,
        session_id: &str,
    ) -> Result<Arc<CleanupLedger>, ServiceError> {
        let user = &request.account.user_id;
        let owner_id = canvas_owner_id(&request.project_id);
        let mut sessions = self
            .scoped_sessions
            .lock()
            .map_err(|_| ServiceError::internal())?;
        if sessions.len() >= MAX_ACTIVE_SCOPED_SESSIONS {
            return Err(ServiceError::new(
                "scoped_session_capacity",
                "Too many scoped agent sessions are already running. Finish one and try again.",
                true,
            ));
        }
        let occupied = sessions.values().any(|owner| {
            owner.kind == ScopedSessionKind::Canvas
                && owner.user_id == *user
                && owner.owner_id == owner_id
        });
        if occupied {
            return Err(ServiceError::new(
                "canvas_session_active",
                "An agent is already working on this canvas. Wait for it to finish.",
                true,
            ));
        }
        let binding = CanvasBinding::starting(
            request.account.epoch,
            request.thread_id.clone(),
            request.project_id.clone(),
            request.run_id.clone(),
            request.subscriber.clone(),
            request.control.clone(),
        );
        let ledger = binding.cleanup.clone();
        sessions.insert(
            session_id.to_owned(),
            ScopedSessionOwnership {
                user_id: user.clone(),
                owner_id,
                harness_id: request.harness_id.clone(),
                kind: ScopedSessionKind::Canvas,
                pending_decisions: HashMap::new(),
                canvas: Some(binding),
            },
        );
        Ok(ledger)
    }

    /// Remove the slot only if it is still this `Starting` owner (the grant was never issued).
    pub(super) fn remove_starting_owner(&self, session_id: &str, control: &CanvasStartControl) {
        let Ok(mut sessions) = self.scoped_sessions.lock() else {
            return;
        };
        let owned = sessions
            .get(session_id)
            .and_then(|owner| owner.canvas.as_ref())
            .is_some_and(|binding| {
                matches!(&binding.phase, CanvasPhase::Starting(own) if own.same_owner(control))
                    && binding.bridge.is_none()
            });
        if owned {
            sessions.remove(session_id);
        }
    }

    /// Flip to `Closing` (cancelling the shared control first), then revoke outside every lock.
    pub(crate) fn revoke_canvas_slot(&self, session_id: &str) {
        let _ = self.invalidate_canvas_slot(session_id);
        self.canvas_mcp.revoke_session(session_id);
    }

    /// The commit-ownership write: only for the exact `Starting` slot, with a live control and no
    /// bridge yet. From here every invalidation and close of this slot knows which epoch may hold a child.
    pub(super) fn commit_canvas_bridge(
        &self,
        start: &Start,
        bridge: &Arc<HarnessHostBridge>,
    ) -> bool {
        let Ok(mut sessions) = self.scoped_sessions.lock() else {
            return false;
        };
        let Some(owner) = sessions.get_mut(&start.session_id) else {
            return false;
        };
        let request = start.grant();
        let Some(binding) = owner.canvas.as_mut() else {
            return false;
        };
        let exact = owner.user_id == request.account.user_id
            && binding.account_epoch == request.account.epoch
            && binding.thread_id == request.thread_id
            && binding.project_id == request.project_id
            && binding.run_id == request.run_id
            && Arc::ptr_eq(&binding.cleanup, &start.ledger);
        let live = matches!(&binding.phase,
            CanvasPhase::Starting(control) if control.same_owner(&start.request.control) && control.is_live());
        if !exact || !live || binding.bridge.is_some() {
            return false;
        }
        binding.bridge = Some(Arc::downgrade(bridge));
        binding.stop = Some(bridge.stop_witness());
        true
    }

    /// A failure BEFORE the enqueue: nothing was created. Removal is guarded by `never_enqueued`.
    pub(super) fn abort_canvas_before_enqueue(
        &self,
        start: &Start,
        error: ServiceError,
    ) -> ServiceError {
        self.revoke_canvas_slot(&start.session_id);
        if let Some(facts) = self.remove_never_enqueued(&start.session_id, &start.ledger) {
            self.publish_canvas_retired(&facts);
        }
        error
    }

    /// A failure AFTER the enqueue: the host may hold a child. Close it once under a bound; an
    /// unresolved close keeps the slot `Closing` with its witness and publishes `pending`.
    pub(super) async fn cleanup_canvas_after_enqueue(
        self: &Arc<Self>,
        start: &Start,
        error: ServiceError,
    ) -> ServiceError {
        self.revoke_canvas_slot(&start.session_id);
        let retained = start.retained();
        let close = close_canvas_session_bounded(
            self.clone(),
            &retained.user_id,
            &retained,
            LATE_CLOSE_BOUND,
        );
        let closed = tokio::time::timeout(LATE_CLOSE_BOUND * 3, close).await;
        if !matches!(closed, Ok(Ok(()))) {
            if let Some(facts) = self.canvas_facts(&start.session_id) {
                self.publish_canvas_pending(&facts);
            }
        }
        error
    }

    fn canvas_facts(&self, session_id: &str) -> Option<CanvasSlotFacts> {
        let sessions = self.scoped_sessions.lock().ok()?;
        let binding = sessions.get(session_id)?.canvas.as_ref()?;
        Some(CanvasSlotFacts::of(session_id, binding))
    }
}
