//! State machine for onboarding voice hold and hands-free lock transitions.

use std::sync::{Mutex, PoisonError};

#[derive(Default)]
struct Inner {
    holding: bool,
    locked: bool,
    bound: bool,
    epoch: u64,
}

/// Tracks the onboarding voice step's hold and hands-free lock state across key edges.
#[derive(Default)]
pub struct OnboardingVoiceState {
    inner: Mutex<Inner>,
}

impl OnboardingVoiceState {
    pub(super) fn epoch(&self) -> u64 {
        self.inner
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .epoch
    }

    pub fn reset(&self) -> bool {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let was_bound = guard.bound;
        let next_epoch = guard.epoch.wrapping_add(1);
        *guard = Inner {
            epoch: next_epoch,
            ..Inner::default()
        };
        was_bound
    }

    pub(super) fn begin_hold(&self, expected_epoch: u64) -> (bool, bool) {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        if guard.epoch != expected_epoch || guard.holding || guard.locked {
            return (false, false);
        }
        let needs_bind = !guard.bound;
        guard.bound = true;
        guard.holding = true;
        (true, needs_bind)
    }

    /// Returns `(should_act, from_active_hold, needs_bind)`.
    pub(super) fn lock_handsfree(&self, expected_epoch: u64) -> (bool, bool, bool) {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        if guard.epoch != expected_epoch || guard.locked {
            return (false, false, false);
        }
        let from_hold = std::mem::replace(&mut guard.holding, false);
        let needs_bind = !guard.bound;
        guard.bound = true;
        guard.locked = true;
        (true, from_hold, needs_bind)
    }

    /// Returns `true` when releasing the talk key should close push-to-talk capture.
    pub(super) fn release_hold(&self) -> bool {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        guard.epoch = guard.epoch.wrapping_add(1);
        let was_holding = std::mem::replace(&mut guard.holding, false);
        was_holding && !guard.locked
    }

    pub(super) fn clear_call(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        guard.epoch = guard.epoch.wrapping_add(1);
        guard.holding = false;
        guard.locked = false;
    }
}

#[cfg(test)]
mod tests {
    use super::OnboardingVoiceState;

    #[test]
    fn hold_releases_unless_upgraded_to_handsfree_lock() {
        let state = OnboardingVoiceState::default();
        let e0 = state.epoch();
        assert_eq!(state.begin_hold(e0), (true, true));
        assert_eq!(state.begin_hold(e0), (false, false));
        assert!(state.release_hold());
        assert!(!state.release_hold());
        // Stale epoch before release_hold is rejected so a quick tap never strands capture open.
        assert_eq!(state.begin_hold(e0), (false, false));

        let e1 = state.epoch();
        assert_eq!(state.begin_hold(e1), (true, false));
        assert_eq!(state.lock_handsfree(e1), (true, true, false));
        assert_eq!(state.lock_handsfree(e1), (false, false, false));
        assert!(!state.release_hold());

        assert!(state.reset());
        assert!(!state.reset());
    }
}
