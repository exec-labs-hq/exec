//! Onboarding-scoped voice capture commands on [`VoiceInputBridge`].
//!
//! Global voice keys stay locked (`keys_paused == true`) throughout onboarding so OS hotkeys,
//! wake-phrase listening, and other apps never trigger capture. Only the Console's explicit
//! onboarding step controller invokes these methods while teaching push-to-talk and hands-free.

use super::{host, ptt_edge, Mode, VoiceInputBridge, WriteAcceptance};

impl VoiceInputBridge {
    /// Start push-to-talk capture for the active onboarding step while honoring timed snoozes.
    pub fn onboarding_ptt_start(&self) -> WriteAcceptance {
        if self.shared.snoozed_only("onboarding push-to-talk") {
            return WriteAcceptance::Accepted;
        }
        let (state, mode) = {
            let current = self.shared.state_tx.borrow();
            (current.state, current.mode)
        };
        let accepted = ptt_edge::write(&self.shared.writer, true);
        if accepted != WriteAcceptance::Rejected {
            let mut inner = self
                .shared
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            inner.mode = Some(Mode::PushToTalk);
            inner.ptt_start_cue(state, mode);
        }
        accepted
    }

    /// Start hands-free capture directly for the active onboarding step when no PTT hold preceded it.
    pub fn onboarding_lock_handsfree(&self) -> WriteAcceptance {
        if self.shared.snoozed_only("onboarding hands-free capture") {
            return WriteAcceptance::Accepted;
        }
        self.shared
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .mode = Some(Mode::HandsFree);
        self.shared.write_capture(&host::handsfree_start())
    }
}
