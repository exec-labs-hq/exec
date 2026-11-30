//! State machine for onboarding voice hold, hands-free lock, and dictation press epochs.

use std::sync::{Mutex, PoisonError};

#[derive(Default)]
struct Inner {
    holding: bool,
    locked: bool,
    bound: bool,
    next_token: u64,
    released_hold_token: u64,
    cancelled_token: u64,
    locked_token: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::voice_input) enum Start {
    Hold,
    HandsFree,
    Upgrade,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::voice_input) enum StartVerdict {
    Started,
    Absorbed,
    Superseded,
    Unavailable,
}

/// Tracks the onboarding voice step's hold, hands-free lock, and dictation press state.
#[derive(Default)]
pub struct OnboardingVoiceState {
    inner: Mutex<Inner>,
    dictation_epoch: Mutex<u64>,
}

impl OnboardingVoiceState {
    pub(in crate::voice_input) fn reserve_start(&self) -> u64 {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        guard.next_token = guard.next_token.wrapping_add(1);
        guard.next_token
    }

    pub(super) fn reserve_dictation(&self) -> u64 {
        let mut epoch = self
            .dictation_epoch
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        *epoch = epoch.wrapping_add(1);
        *epoch
    }

    pub(super) fn dispatch_dictation(
        &self,
        expected_down_epoch: Option<u64>,
        send: impl FnOnce() -> bool,
    ) -> Result<bool, ()> {
        let epoch = self
            .dictation_epoch
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if expected_down_epoch.is_some_and(|expected| *epoch != expected) {
            return Err(());
        }
        Ok(send())
    }

    pub fn reset(&self) -> bool {
        {
            let mut epoch = self
                .dictation_epoch
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            *epoch = epoch.wrapping_add(1);
        }
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let was_bound = guard.bound;
        let next = guard.next_token.wrapping_add(1);
        *guard = Inner {
            next_token: next,
            released_hold_token: next,
            cancelled_token: next,
            ..Inner::default()
        };
        was_bound
    }

    /// Admit and enqueue binding and capture under one lock. Superseded or duplicate gestures
    /// never silently masquerade as accepted starts.
    pub(in crate::voice_input) fn start(
        &self,
        token: u64,
        hands_free: bool,
        bind: impl FnOnce() -> bool,
        send: impl FnOnce(Start) -> bool,
    ) -> StartVerdict {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        if token <= guard.cancelled_token || (!hands_free && token <= guard.released_hold_token) {
            return StartVerdict::Superseded;
        }
        if guard.locked {
            return if !hands_free && token < guard.locked_token {
                StartVerdict::Absorbed
            } else {
                StartVerdict::Superseded
            };
        }
        if !hands_free && guard.holding {
            return StartVerdict::Superseded;
        }
        if !guard.bound {
            guard.bound = bind();
            if !guard.bound {
                return StartVerdict::Unavailable;
            }
        }
        let action = match (hands_free, guard.holding) {
            (true, true) => Start::Upgrade,
            (true, false) => Start::HandsFree,
            (false, _) => Start::Hold,
        };
        let accepted = send(action);
        if !accepted {
            guard.holding = false;
            guard.locked = false;
            return StartVerdict::Unavailable;
        }
        guard.holding = action == Start::Hold;
        guard.locked = hands_free;
        if hands_free {
            guard.locked_token = token;
        }
        StartVerdict::Started
    }

    #[cfg(test)]
    fn release_hold(&self) -> bool {
        self.finish_hold(|| ()).is_some()
    }

    pub(super) fn finish_hold<T>(&self, finish: impl FnOnce() -> T) -> Option<T> {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        guard.released_hold_token = guard.next_token;
        let was_holding = std::mem::replace(&mut guard.holding, false);
        (was_holding && !guard.locked).then(finish)
    }

    pub(super) fn with_active_call<T>(&self, send: impl FnOnce() -> T) -> Option<T> {
        let guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        (guard.locked || guard.holding).then(send)
    }

    pub(super) fn clear_call(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        guard.cancelled_token = guard.next_token;
        guard.released_hold_token = guard.next_token;
        guard.holding = false;
        guard.locked = false;
    }
}

#[cfg(test)]
mod tests {
    use super::{OnboardingVoiceState, Start, StartVerdict};

    const BIND: fn() -> bool = || true;
    const SEND: fn(Start) -> bool = |_| true;

    #[test]
    fn context_is_scoped_to_an_active_onboarding_call() {
        let state = OnboardingVoiceState::default();
        assert_eq!(state.with_active_call(|| ()), None);
        let first = state.reserve_start();
        assert_eq!(state.start(first, false, BIND, SEND), StartVerdict::Started);
        assert_eq!(state.finish_hold(|| "stop"), Some("stop"));
        assert_eq!(state.with_active_call(|| ()), None);
        let second = state.reserve_start();
        assert_eq!(state.start(second, true, BIND, SEND), StartVerdict::Started);
        assert_eq!(state.with_active_call(|| ()), Some(()));
        assert!(state.reset());
        assert_eq!(state.with_active_call(|| ()), None);
    }

    #[test]
    fn hold_releases_unless_upgraded_to_handsfree_lock() {
        let state = OnboardingVoiceState::default();
        let first = state.reserve_start();
        assert_eq!(
            state.start(first, false, BIND, |kind| kind == Start::Hold),
            StartVerdict::Started
        );
        let dup = state.reserve_start();
        assert_eq!(
            state.start(dup, false, BIND, SEND),
            StartVerdict::Superseded
        );
        assert!(state.release_hold());
        assert!(!state.release_hold());
        assert_eq!(
            state.start(first, false, BIND, SEND),
            StartVerdict::Superseded
        );

        let hold = state.reserve_start();
        assert_eq!(
            state.start(hold, false, || panic!("already bound"), SEND),
            StartVerdict::Started
        );
        let upgrade = state.reserve_start();
        assert_eq!(
            state.start(upgrade, true, BIND, |kind| kind == Start::Upgrade),
            StartVerdict::Started
        );
        let dup_lock = state.reserve_start();
        assert_eq!(
            state.start(dup_lock, true, BIND, SEND),
            StartVerdict::Superseded
        );
        assert!(!state.release_hold());
        assert!(state.reset());
        assert!(!state.reset());
    }

    #[test]
    fn refusal_does_not_leave_capture_admitted_and_a_successful_bind_can_be_retired() {
        let state = OnboardingVoiceState::default();
        let first = state.reserve_start();
        assert_eq!(
            state.start(first, false, || false, |_| panic!("bind failed")),
            StartVerdict::Unavailable
        );
        let second = state.reserve_start();
        assert_eq!(
            state.start(second, true, BIND, |_| false),
            StartVerdict::Unavailable
        );
        assert_eq!(state.with_active_call(|| ()), None);
        assert!(state.reset());
    }
}
