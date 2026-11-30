//! Admission belongs to one held press, including while its permission read is pending.

use std::sync::Mutex;

use crate::context::{is_sensitive_context, FocusedApp};
use crate::ndjson::WriteAcceptance;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum VoiceKeyIntent {
    Hold,
    Lock,
    ReleasedLock,
}

#[derive(Default)]
pub(crate) struct VoiceKeyTracker {
    sequence: u64,
    pending: Option<(u64, VoiceKeyIntent)>,
    active: bool,
    /// The held press switched to hands-free, so its release must not close the microphone.
    locked: bool,
}

impl VoiceKeyTracker {
    /// Command during an admitted hold acts now. During the microphone check, remember the
    /// request for that press so a fast Option + Command chord is not lost.
    pub(crate) fn lock_in_hold(&mut self) -> bool {
        if let Some((_, intent)) = &mut self.pending {
            *intent = match *intent {
                VoiceKeyIntent::Hold => VoiceKeyIntent::Lock,
                VoiceKeyIntent::Lock => VoiceKeyIntent::Hold,
                VoiceKeyIntent::ReleasedLock => VoiceKeyIntent::ReleasedLock,
            };
            return false;
        }
        if !self.active {
            return false;
        }
        self.locked = !self.locked;
        true
    }

    pub(crate) fn is_active(&self) -> bool {
        self.active
    }

    pub(crate) fn is_locked(&self) -> bool {
        self.locked
    }

    /// Whether the hold that just ended had switched to hands-free. Clears the mark.
    pub(crate) fn take_locked(&mut self) -> bool {
        std::mem::take(&mut self.locked)
    }

    pub(crate) fn cancel(&mut self) {
        self.pending = None;
        self.active = false;
        self.locked = false;
    }

    pub(crate) fn begin(&mut self, focused: &Option<FocusedApp>) -> Option<u64> {
        if is_sensitive_context(focused) {
            self.pending = None;
            return None;
        }
        if self.active
            || matches!(
                self.pending,
                Some((_, VoiceKeyIntent::Hold | VoiceKeyIntent::Lock))
            )
        {
            return None;
        }
        self.sequence = self.sequence.checked_add(1)?;
        self.locked = false;
        self.pending = Some((self.sequence, VoiceKeyIntent::Hold));
        Some(self.sequence)
    }

    pub(crate) fn is_pending(&self, press: u64) -> bool {
        self.pending.is_some_and(|(id, _)| id == press)
    }

    pub(crate) fn complete(&mut self, press: u64, granted: bool) -> Option<VoiceKeyIntent> {
        if !self.is_pending(press) {
            return None;
        }
        let (_, intent) = self.pending.take()?;
        self.active = granted && intent != VoiceKeyIntent::ReleasedLock;
        self.locked = granted && intent == VoiceKeyIntent::Lock;
        granted.then_some(intent)
    }

    pub(crate) fn release(&mut self) -> bool {
        // Only the explicit hands-free gesture can outlive the physical hold.
        self.pending = self.pending.and_then(|(id, intent)| {
            (intent != VoiceKeyIntent::Hold).then_some((id, VoiceKeyIntent::ReleasedLock))
        });
        std::mem::take(&mut self.active)
    }

    pub(crate) fn toggle_in_hold(
        tracker: &Mutex<Self>,
        paused: bool,
        handsfree_active: bool,
        snoozed: bool,
        toggle: impl FnOnce(),
        cancel_ink: impl FnOnce(),
    ) {
        if paused {
            return;
        }
        let hanging_up = {
            let mut guard = tracker.lock().unwrap();
            if !handsfree_active && snoozed && guard.is_active() {
                drop(guard);
                toggle();
                return;
            }
            if !guard.lock_in_hold() {
                return;
            }
            let hanging_up = handsfree_active || !guard.is_locked();
            if hanging_up {
                guard.cancel();
            }
            hanging_up
        };
        if hanging_up {
            cancel_ink();
        }
        toggle();
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn admit_press(
        tracker: &Mutex<Self>,
        press: u64,
        granted: bool,
        suppressed: impl FnOnce() -> bool,
        was_handsfree: bool,
        snoozed: bool,
        start: impl FnOnce(VoiceKeyIntent) -> WriteAcceptance,
        after_lock: impl FnOnce(),
        start_ink: impl FnOnce(),
    ) -> Option<Option<WriteAcceptance>> {
        let acceptance = {
            let mut tracker = tracker.lock().unwrap();
            if !tracker.is_pending(press) {
                return None;
            }
            if suppressed() {
                tracker.cancel();
                return None;
            }
            if let Some(intent) = tracker.complete(press, granted) {
                let acceptance = start(intent);
                let ended_call = was_handsfree && intent != VoiceKeyIntent::Hold;
                if acceptance == WriteAcceptance::Rejected || snoozed || ended_call {
                    tracker.cancel();
                } else if intent != VoiceKeyIntent::ReleasedLock {
                    start_ink();
                }
                Some(acceptance)
            } else {
                None
            }
        };
        after_lock();
        Some(acceptance)
    }
}

#[cfg(test)]
#[path = "admission_tests.rs"]
mod tests;
