//! Canvas slot promotion, the first-send mark and the exact-epoch lookups (contracts 12.4.2).
//! Same lock discipline as `canvas_admission.rs`: the `state` lock and the slot map are never nested.

use super::canvas_admission::{exact, exact_mut};
use super::canvas_binding::CanvasBinding;
use super::canvas_types::{
    canvas_owner_id, canvas_unavailable, CanvasMcpGrantRequest, CanvasPhase, CanvasRetained,
};
use super::*;
use crate::auth_session::AccountLease;

impl HarnessHostRuntime {
    /// Promote `Starting` to `Ready` for exactly the captured bridge. Any other running bridge, a
    /// restart, an invalidated slot or a dead control returns `false` (the caller closes on the
    /// captured bridge).
    pub(crate) fn promote_canvas_ready(
        &self,
        session_id: &str,
        account: &AccountLease,
        bridge: &Arc<HarnessHostBridge>,
    ) -> bool {
        {
            let Ok(state) = self.state.lock() else {
                return false;
            };
            let current = matches!(&*state, RuntimeState::Running { user_id, bridge: running }
                if *user_id == account.user_id
                    && Arc::ptr_eq(running, bridge)
                    && !bridge.is_terminal()
                    && bridge.current_session_ids().iter().any(|id| id == session_id));
            if !current {
                return false;
            }
        }
        let Ok(mut sessions) = self.scoped_sessions.lock() else {
            return false;
        };
        let Some(owner) = sessions.get_mut(session_id) else {
            return false;
        };
        if owner.kind != ScopedSessionKind::Canvas || owner.user_id != account.user_id {
            return false;
        }
        let Some(binding) = owner.canvas.as_mut() else {
            return false;
        };
        let live = matches!(&binding.phase, CanvasPhase::Starting(control) if control.is_live());
        let captured = binding
            .bridge
            .as_ref()
            .is_some_and(|weak| Weak::ptr_eq(weak, &Arc::downgrade(bridge)));
        if !live || !captured || binding.account_epoch != account.epoch {
            return false;
        }
        binding.phase = CanvasPhase::Ready;
        true
    }

    /// The R1 step of the first native send: under the slot lock, the slot still has the exact
    /// fields, is `Ready` and holds exactly `bridge`; then `prompted` becomes true (monotonic).
    pub(crate) fn mark_canvas_prompted(
        &self,
        request: &CanvasMcpGrantRequest,
        bridge: &Arc<HarnessHostBridge>,
    ) -> bool {
        let Ok(mut sessions) = self.scoped_sessions.lock() else {
            return false;
        };
        let Some(binding) = sessions
            .get_mut(&request.harness_session_id)
            .and_then(|owner| exact_mut(owner, request))
        else {
            return false;
        };
        let held = binding
            .bridge
            .as_ref()
            .is_some_and(|weak| Weak::ptr_eq(weak, &Arc::downgrade(bridge)));
        if !held || binding.phase != CanvasPhase::Ready {
            return false;
        }
        binding.prompted = true;
        true
    }

    /// The exact slot's binding (any phase), for live controls.
    pub(crate) fn canvas_binding_for(
        &self,
        request: &CanvasMcpGrantRequest,
    ) -> Option<CanvasBinding> {
        let sessions = self.scoped_sessions.lock().ok()?;
        sessions
            .get(&request.harness_session_id)
            .and_then(|owner| exact(owner, request))
            .cloned()
    }

    /// The exact retained slot in ANY phase with no liveness check (data comparison under the slot
    /// lock only). Matches the stored user and the binding's CAPTURED epoch.
    pub(crate) fn retained_canvas_binding(
        &self,
        retained: &CanvasRetained,
    ) -> Option<CanvasBinding> {
        let sessions = self.scoped_sessions.lock().ok()?;
        let owner = sessions.get(&retained.session_id)?;
        let binding = owner.canvas.as_ref()?;
        (owner.kind == ScopedSessionKind::Canvas
            && owner.user_id == retained.user_id
            && owner.owner_id == canvas_owner_id(&retained.project_id)
            && binding.account_epoch == retained.account_epoch
            && binding.thread_id == retained.thread_id
            && binding.project_id == retained.project_id
            && binding.run_id == retained.run_id)
            .then(|| binding.clone())
    }

    /// Live Canvas controls never boot and never reach another epoch.
    pub(crate) fn running_bridge_exact(
        &self,
        user_id: &str,
        owner: &Weak<HarnessHostBridge>,
    ) -> Result<Arc<HarnessHostBridge>, ServiceError> {
        let state = self.state.lock().map_err(|_| ServiceError::internal())?;
        match &*state {
            RuntimeState::Running {
                user_id: running,
                bridge,
            } if running == user_id
                && !bridge.is_terminal()
                && Weak::ptr_eq(&Arc::downgrade(bridge), owner) =>
            {
                Ok(bridge.clone())
            }
            RuntimeState::Starting => Err(ServiceError::new(
                "harness_starting",
                "Coding agents are still starting. Try again shortly.",
                true,
            )),
            _ => Err(canvas_unavailable()),
        }
    }
}
