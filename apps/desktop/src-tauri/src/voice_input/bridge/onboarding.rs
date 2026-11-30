//! Onboarding-scoped voice capture commands on [`VoiceInputBridge`].
//!
//! Global voice keys stay locked (`keys_paused == true`) throughout onboarding so OS hotkeys,
//! wake-phrase listening, and other apps never trigger capture. Only the Console's explicit
//! onboarding step controller invokes these methods while teaching push-to-talk and hands-free.

use super::{host, ptt_edge, Mode, VoiceInputBridge, WriteAcceptance};

use crate::voice_input::onboarding::ONBOARDING_CONVERSATION_ID;

impl VoiceInputBridge {
    pub(super) fn admit_onboarding_start(snoozed: bool) -> Result<(), WriteAcceptance> {
        if snoozed {
            Err(WriteAcceptance::Rejected)
        } else {
            Ok(())
        }
    }

    pub fn bind_onboarding(&self, model: Option<String>, voice: Option<String>) -> WriteAcceptance {
        // A rapid hands-free chord must never reach the host before its voice destination.
        self.shared.write_priority(&host::bind_conversation(
            Some(ONBOARDING_CONVERSATION_ID.into()),
            model,
            voice,
            true,
        ))
    }

    pub fn onboarding_screen_image(&self, image: String) -> WriteAcceptance {
        let bound = self
            .shared
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .bound_conversation_id
            .as_deref()
            == Some(ONBOARDING_CONVERSATION_ID);
        if bound {
            self.screen_image(image)
        } else {
            WriteAcceptance::Rejected
        }
    }

    /// Start push-to-talk capture for the active onboarding step while honoring timed snoozes.
    pub fn onboarding_ptt_start(&self) -> WriteAcceptance {
        if let Err(res) =
            Self::admit_onboarding_start(self.shared.snoozed_only("onboarding push-to-talk"))
        {
            return res;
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

    /// Lock capture even if the voice host has already auto-locked the held key.
    pub fn onboarding_lock_handsfree(&self) -> WriteAcceptance {
        if let Err(res) =
            Self::admit_onboarding_start(self.shared.snoozed_only("onboarding hands-free capture"))
        {
            return res;
        }
        self.shared
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .mode = Some(Mode::HandsFree);
        // A queued hold must never reach the host after the hands-free lock.
        self.shared.cancel_call(&host::handsfree_start())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snoozed_onboarding_starts_return_rejected_instead_of_noop_accepted() {
        assert_eq!(VoiceInputBridge::admit_onboarding_start(false), Ok(()));
        assert_eq!(
            VoiceInputBridge::admit_onboarding_start(true),
            Err(WriteAcceptance::Rejected)
        );
    }
}
