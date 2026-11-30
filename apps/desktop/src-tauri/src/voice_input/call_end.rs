//! Boundary cues owned by `Inner`: push-to-talk wake/dictation edges and goodbye on call end.
use std::time::Instant;

use super::{HostToVoiceInput, Inner, Shared, WriteAcceptance};
use crate::state::{Mode, SessionState};
use crate::voice_cues::{self, VoiceCue};

impl Inner {
    pub(super) fn call_started(&mut self, id: String) {
        self.call_id = Some(id);
        self.end_requested = false;
    }

    pub(super) fn has_live_call(&self, state: SessionState) -> bool {
        self.spoken_replies
            && (self.call_id.is_some()
                || !matches!(state, SessionState::Idle | SessionState::Error))
    }

    pub(super) fn call_command(
        &mut self,
        message: &HostToVoiceInput,
        accepted: WriteAcceptance,
        hands_free: bool,
    ) {
        if accepted == WriteAcceptance::Rejected {
            return;
        }
        match message {
            HostToVoiceInput::EndCallMessage(_) => self.end_requested = self.call_id.is_some(),
            HostToVoiceInput::HandsfreeToggleMessage(_) if hands_free => {
                self.end_requested = self.call_id.is_some();
            }
            HostToVoiceInput::BindConversationMessage(m) => {
                let next_spoken = m.spoken_replies.unwrap_or(self.spoken_replies);
                if !self.spoken_replies || !next_spoken {
                    self.call_id = None;
                }
                self.bound_conversation_id.clone_from(&m.conversation_id);
                self.spoken_replies = next_spoken;
                self.end_requested = false;
            }
            HostToVoiceInput::SetSpokenRepliesMessage(m) => {
                if self.spoken_replies != m.enabled {
                    self.call_id = None;
                }
                self.spoken_replies = m.enabled;
                self.end_requested = false;
            }
            HostToVoiceInput::UnbindConversationMessage(m) => {
                if !m.conversation_id.is_empty()
                    && self.bound_conversation_id.as_deref() == Some(m.conversation_id.as_str())
                {
                    self.call_id = None;
                    self.bound_conversation_id = None;
                    self.spoken_replies = false;
                }
                self.end_requested = false;
            }
            HostToVoiceInput::ShutdownMessage(_) | HostToVoiceInput::AuthClearedMessage(_) => {
                self.call_id = None;
                self.bound_conversation_id = None;
                self.spoken_replies = false;
                self.end_requested = false;
            }
            HostToVoiceInput::SetVoiceMessage(_) | HostToVoiceInput::RetryVoiceMessage(_) => {
                self.end_requested = false;
            }
            _ => {}
        }
    }

    /// Opening push-to-talk cues only when waking voice from rest; turns inside a live call stay silent.
    pub(super) fn ptt_start_cue(&self, state: SessionState, mode: Option<Mode>) {
        if self.is_snoozed() || mode == Some(Mode::HandsFree) {
            return;
        }
        let call_live =
            self.call_id.is_some() || !matches!(state, SessionState::Idle | SessionState::Error);
        if !call_live {
            voice_cues::play(VoiceCue::Start);
        }
    }

    /// Releasing push-to-talk cues only for dictation; on a spoken call it hands the floor to the voice.
    pub(super) fn ptt_stop_cue(&self, mode: Option<Mode>) {
        if self.is_snoozed() || self.muted || mode == Some(Mode::HandsFree) {
            return;
        }
        if !self.spoken_replies && self.call_id.is_none() {
            voice_cues::play(VoiceCue::Stop);
        }
    }

    pub(super) fn call_ended(&mut self, id: &str, reason: &str) {
        if self.call_id.as_deref() != Some(id) {
            return;
        }
        self.call_id = None;
        if std::mem::take(&mut self.end_requested) && reason == "stopped" {
            voice_cues::play(VoiceCue::End);
        }
    }

    pub(super) fn is_snoozed(&self) -> bool {
        self.snoozed_until
            .is_some_and(|until| Instant::now() < until)
    }
}

impl Shared {
    pub(super) fn after_command(
        &self,
        message: &HostToVoiceInput,
        accepted: WriteAcceptance,
        hands_free: bool,
    ) -> WriteAcceptance {
        self.inner
            .lock()
            .unwrap()
            .call_command(message, accepted, hands_free);
        if cancels_ink_on_command(message, hands_free) {
            crate::screen::ink::cancel(&self.app);
        }
        accepted
    }
}

pub(super) fn clear_screen_surfaces(app: &tauri::AppHandle) {
    clear_call_surfaces(app, || {
        crate::screen_grant::clear_all(app);
        crate::screen::ink::cancel(app);
    });
}

pub(super) fn clear_call_surfaces<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    clear_native: impl FnOnce(),
) {
    clear_native();
    crate::voice_input::onboarding::clear_call_state(app);
}

pub(super) fn should_send_handsfree_toggle(
    handsfree_active: bool,
    is_snoozed: impl FnOnce() -> bool,
) -> bool {
    handsfree_active || !is_snoozed()
}

pub(super) fn cancels_ink_on_command(message: &HostToVoiceInput, hands_free: bool) -> bool {
    match message {
        HostToVoiceInput::AuthClearedMessage(_)
        | HostToVoiceInput::EndCallMessage(_)
        | HostToVoiceInput::ShutdownMessage(_)
        | HostToVoiceInput::ToggleCaptureMessage(_)
        | HostToVoiceInput::HandsfreeStopMessage(_) => true,
        HostToVoiceInput::HandsfreeToggleMessage(_) => hands_free,
        HostToVoiceInput::SetSpokenRepliesMessage(m) => !m.enabled,
        HostToVoiceInput::BindConversationMessage(m) => m.spoken_replies == Some(false),
        _ => false,
    }
}

pub(super) fn cancels_ink_on_snapshot(state: SessionState) -> bool {
    matches!(state, SessionState::Idle | SessionState::Error)
}

pub(in crate::voice_input) fn session_for(
    state: super::VoiceInputState,
    hands_free: bool,
) -> (SessionState, Option<Mode>) {
    use super::VoiceInputState;
    let (state, mode) = match state {
        VoiceInputState::Idle => (SessionState::Idle, None),
        VoiceInputState::Listening => (SessionState::PttCapture, Some(Mode::PushToTalk)),
        VoiceInputState::Arming => (SessionState::PttArming, Some(Mode::PushToTalk)),
        VoiceInputState::Locked => (SessionState::HandsfreeLocked, Some(Mode::HandsFree)),
        VoiceInputState::Speaking => (SessionState::Speaking, None),
        VoiceInputState::Thinking => (SessionState::Thinking, None),
        VoiceInputState::Connected => (SessionState::OnCall, None),
        VoiceInputState::Error => (SessionState::Error, None),
    };
    (
        state,
        if hands_free {
            Some(Mode::HandsFree)
        } else {
            mode
        },
    )
}
