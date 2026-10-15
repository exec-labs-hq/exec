//! Canvas slot admission and invalidation (contracts 12.4.2).
//!
//! Lock order, total: the runtime `state` lock and the slot-map lock are NEVER nested; every callback
//! (grant registry, account, clock, gate) runs with no runtime lock held. Queries never await.
//! Promotion, the first-send mark and the exact-epoch lookups are in `canvas_lookup.rs`.

use super::canvas_binding::CanvasBinding;
use super::canvas_types::{canvas_owner_id, CanvasMcpGrantRequest, CanvasPhase};
use super::*;
use crate::auth_session::AccountLease;

/// `Admission`: a live `Starting` slot counts (initialize and tool registration).
/// `Effects`: only `Ready` with `prompted == true` counts (every native Canvas tool effect).
#[derive(Clone, Copy, PartialEq, Eq)]
enum SlotMode {
    Admission,
    Effects,
}

/// Every identity field of the request against the slot and its binding.
pub(super) fn exact<'a>(
    owner: &'a ScopedSessionOwnership,
    request: &CanvasMcpGrantRequest,
) -> Option<&'a CanvasBinding> {
    let binding = owner.canvas.as_ref()?;
    (owner.kind == ScopedSessionKind::Canvas
        && owner.user_id == request.account.user_id
        && owner.owner_id == canvas_owner_id(&request.project_id)
        && binding.account_epoch == request.account.epoch
        && binding.thread_id == request.thread_id
        && binding.project_id == request.project_id
        && binding.run_id == request.run_id)
        .then_some(binding)
}

pub(super) fn exact_mut<'a>(
    owner: &'a mut ScopedSessionOwnership,
    request: &CanvasMcpGrantRequest,
) -> Option<&'a mut CanvasBinding> {
    exact(owner, request)?;
    owner.canvas.as_mut()
}

/// Pure, under the caller's lock. `None` when the slot is not Canvas or is already `Closing`.
/// A `Starting` control is cancelled FIRST (atomic store on the flag the transport shares), only then
/// is the phase set, so no observer sees `Closing` with a live control.
pub(crate) fn flip_canvas_closing(
    owner: &mut ScopedSessionOwnership,
    session_id: &str,
) -> Option<CanvasMcpGrantRequest> {
    if owner.kind != ScopedSessionKind::Canvas {
        return None;
    }
    let user_id = owner.user_id.clone();
    let binding = owner.canvas.as_mut()?;
    match &binding.phase {
        CanvasPhase::Closing => return None,
        CanvasPhase::Starting(control) => control.cancel(),
        CanvasPhase::Ready => {}
    }
    binding.phase = CanvasPhase::Closing;
    Some(CanvasMcpGrantRequest {
        account: AccountLease {
            user_id,
            epoch: binding.account_epoch,
        },
        thread_id: binding.thread_id.clone(),
        project_id: binding.project_id.clone(),
        run_id: binding.run_id.clone(),
        harness_session_id: session_id.to_owned(),
    })
}

fn same_bridge(
    left: &Option<Weak<HarnessHostBridge>>,
    right: &Option<Weak<HarnessHostBridge>>,
) -> bool {
    matches!((left, right), (Some(left), Some(right)) if Weak::ptr_eq(left, right))
}

impl HarnessHostRuntime {
    /// Hub-level admission: a live `Starting` slot or a `Ready` slot of the exact epoch.
    pub fn canvas_session_is_admitted(&self, request: &CanvasMcpGrantRequest) -> bool {
        self.canvas_slot_check(request, SlotMode::Admission)
    }

    /// The Canvas EFFECT gate: the exact `Ready` slot whose first native send was dispatched.
    pub fn canvas_session_is_ready(&self, request: &CanvasMcpGrantRequest) -> bool {
        self.canvas_slot_check(request, SlotMode::Effects)
    }

    /// 1. snapshot the exact slot, 2. check the captured bridge with only the `state` lock,
    /// 3. recheck the SAME slot (identical phase identity, and `prompted` for effects).
    fn canvas_slot_check(&self, request: &CanvasMcpGrantRequest, mode: SlotMode) -> bool {
        let id = request.harness_session_id.as_str();
        let (phase, bridge, prompted) = {
            let Ok(sessions) = self.scoped_sessions.lock() else {
                return false;
            };
            let Some(binding) = sessions.get(id).and_then(|owner| exact(owner, request)) else {
                return false;
            };
            (
                binding.phase.clone(),
                binding.bridge.clone(),
                binding.prompted,
            )
        };
        let user = request.account.user_id.as_str();
        match &phase {
            CanvasPhase::Closing => return false,
            CanvasPhase::Starting(control) => {
                if mode == SlotMode::Effects || !control.is_live() {
                    return false;
                }
                if let Some(weak) = &bridge {
                    if !self.bridge_is_current(user, weak) {
                        return false;
                    }
                }
            }
            CanvasPhase::Ready => {
                if mode == SlotMode::Effects && !prompted {
                    return false;
                }
                let Some(weak) = &bridge else {
                    return false;
                };
                if !self.bridge_lists_session(user, weak, id) {
                    return false;
                }
            }
        }
        let Ok(sessions) = self.scoped_sessions.lock() else {
            return false;
        };
        let Some(binding) = sessions.get(id).and_then(|owner| exact(owner, request)) else {
            return false;
        };
        match (&phase, &binding.phase) {
            (CanvasPhase::Starting(first), CanvasPhase::Starting(now)) => {
                first.same_owner(now) && now.is_live() && mode == SlotMode::Admission
            }
            (CanvasPhase::Ready, CanvasPhase::Ready) => {
                same_bridge(&bridge, &binding.bridge)
                    && (mode == SlotMode::Admission || binding.prompted)
            }
            _ => false,
        }
    }

    /// `Running` for this user, not terminal, and exactly this bridge. No slot lock, no uuid check.
    pub(crate) fn bridge_is_current(&self, user_id: &str, weak: &Weak<HarnessHostBridge>) -> bool {
        let Ok(state) = self.state.lock() else {
            return false;
        };
        matches!(&*state, RuntimeState::Running { user_id: running, bridge }
            if running == user_id && !bridge.is_terminal() && Weak::ptr_eq(&Arc::downgrade(bridge), weak))
    }

    /// `bridge_is_current` plus the host listing this session uuid.
    fn bridge_lists_session(
        &self,
        user_id: &str,
        weak: &Weak<HarnessHostBridge>,
        session_id: &str,
    ) -> bool {
        let Ok(state) = self.state.lock() else {
            return false;
        };
        matches!(&*state, RuntimeState::Running { user_id: running, bridge }
            if running == user_id
                && !bridge.is_terminal()
                && Weak::ptr_eq(&Arc::downgrade(bridge), weak)
                && bridge.current_session_ids().iter().any(|id| id == session_id))
    }

    /// Lock, `flip_canvas_closing`, drop. The CALLER then revokes the grant, never under a lock.
    pub(crate) fn invalidate_canvas_slot(&self, session_id: &str) -> Option<CanvasMcpGrantRequest> {
        let mut sessions = self.scoped_sessions.lock().ok()?;
        flip_canvas_closing(sessions.get_mut(session_id)?, session_id)
    }
}
