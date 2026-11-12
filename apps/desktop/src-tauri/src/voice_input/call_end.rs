//! Boundary cues owned by `Inner`: push-to-talk wake/dictation edges and goodbye on call end.
use std::time::Instant;

use super::{HostToVoiceInput, Inner, WriteAcceptance};
use crate::state::{Mode, SessionState};
use crate::voice_cues::{self, VoiceCue};

impl Inner {
    pub(super) fn call_started(&mut self, id: String) {
        self.call_id = Some(id);
        self.end_requested = false;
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
                self.bound_conversation_id.clone_from(&m.conversation_id);
                self.spoken_replies = m.spoken_replies.unwrap_or(self.spoken_replies);
                self.end_requested = false;
            }
            HostToVoiceInput::SetSpokenRepliesMessage(m) => {
                self.spoken_replies = m.enabled;
                self.end_requested = false;
            }
            HostToVoiceInput::UnbindConversationMessage(m) => {
                if !m.conversation_id.is_empty()
                    && self.bound_conversation_id.as_deref() == Some(m.conversation_id.as_str())
                {
                    self.bound_conversation_id = None;
                    self.spoken_replies = false;
                }
                self.end_requested = false;
            }
            HostToVoiceInput::ShutdownMessage(_) | HostToVoiceInput::AuthClearedMessage(_) => {
                self.bound_conversation_id = None;
                self.spoken_replies = false;
                self.end_requested = false;
            }
            // Voice switch and retry are lifecycle changes, not the person hanging up.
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

    fn is_snoozed(&self) -> bool {
        self.snoozed_until
            .is_some_and(|until| Instant::now() < until)
    }
}
