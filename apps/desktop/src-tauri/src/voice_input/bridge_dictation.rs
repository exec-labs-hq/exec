//! The dictation commands the desktop sends to the voice host.
//!
//! Why: dictation shares the host's process and its command queue with voice, but it is its own
//! feature, so its commands live apart from the bridge's call handling.
//! How it fits: `dictation::runner` calls these; each is written ahead of other commands, so a
//! stop can never overtake its start.

use super::*;

impl VoiceInputBridge {
    /// Open the microphone for one dictation take. Written ahead of other commands, so a stop
    /// can never overtake its start.
    pub fn dictation_start(&self, take_id: String, language: Option<String>) -> WriteAcceptance {
        self.shared
            .write_priority(&dictation_start(take_id, language))
    }

    pub fn dictation_stop(&self, take_id: String) -> WriteAcceptance {
        self.shared.write_priority(&dictation_stop(take_id))
    }

    pub fn dictation_cancel(&self) -> WriteAcceptance {
        self.shared.write_priority(&dictation_cancel())
    }

    pub fn dictation_retry(&self, take_id: String) -> WriteAcceptance {
        self.shared.write_priority(&dictation_retry(take_id))
    }
}

fn dictation_start(take_id: String, language: Option<String>) -> HostToVoiceInput {
    HostToVoiceInput::DictationStartMessage(DictationStartMessage {
        t: "dictation_start".into(),
        take_id,
        language,
    })
}

fn dictation_stop(take_id: String) -> HostToVoiceInput {
    HostToVoiceInput::DictationStopMessage(DictationStopMessage {
        t: "dictation_stop".into(),
        take_id,
    })
}

fn dictation_retry(take_id: String) -> HostToVoiceInput {
    HostToVoiceInput::DictationRetryMessage(DictationRetryMessage {
        t: "dictation_retry".into(),
        take_id,
    })
}

fn dictation_cancel() -> HostToVoiceInput {
    HostToVoiceInput::DictationCancelMessage(DictationCancelMessage {
        t: "dictation_cancel".into(),
    })
}
