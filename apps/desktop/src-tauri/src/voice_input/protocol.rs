//! Schema-generated Voice Input Host protocol bindings.
//!
//! The TypeScript source under `packages/core/src/voice-input/protocol.ts` is
//! the wire-contract authority.  This module contains constructors and
//! discriminant dispatch only; it never recreates message fields by hand.

#![allow(
    clippy::clone_on_copy,
    clippy::enum_variant_names,
    clippy::large_enum_variant
)]

include!(concat!(
    env!("OUT_DIR"),
    "/voice_input_protocol.generated.rs"
));
include!("protocol_version.generated.rs");

pub mod host {
    use super::*;

    macro_rules! empty {
        ($name:ident, $variant:ident, $message:ident, $tag:literal) => {
            pub fn $name() -> HostToVoiceInput {
                HostToVoiceInput::$variant($message { t: $tag.into() })
            }
        };
    }

    empty!(
        auth_cleared,
        AuthClearedMessage,
        AuthClearedMessage,
        "auth_cleared"
    );
    empty!(
        release_voice,
        ReleaseVoiceMessage,
        ReleaseVoiceMessage,
        "release_voice"
    );
    empty!(end_call, EndCallMessage, EndCallMessage, "end_call");
    empty!(
        toggle_capture,
        ToggleCaptureMessage,
        ToggleCaptureMessage,
        "toggle_capture"
    );
    empty!(ptt_start, PttStartMessage, PttStartMessage, "ptt_start");
    empty!(ptt_stop, PttStopMessage, PttStopMessage, "ptt_stop");
    empty!(
        handsfree_start,
        HandsfreeStartMessage,
        HandsfreeStartMessage,
        "handsfree_start"
    );
    empty!(
        handsfree_stop,
        HandsfreeStopMessage,
        HandsfreeStopMessage,
        "handsfree_stop"
    );
    empty!(
        handsfree_toggle,
        HandsfreeToggleMessage,
        HandsfreeToggleMessage,
        "handsfree_toggle"
    );
    empty!(barge_in, BargeInMessage, BargeInMessage, "barge_in");
    empty!(
        stop_speaking,
        StopSpeakingMessage,
        StopSpeakingMessage,
        "stop_speaking"
    );
    empty!(
        retry_voice,
        RetryVoiceMessage,
        RetryVoiceMessage,
        "retry_voice"
    );
    empty!(shutdown, ShutdownMessage, ShutdownMessage, "shutdown");

    pub fn hello(v: u32) -> HostToVoiceInput {
        HostToVoiceInput::HelloMessage(HelloMessage {
            t: "hello".into(),
            v: v.into(),
        })
    }

    pub fn auth_session(
        access_token: String,
        expires_at: i64,
        generation: u64,
    ) -> HostToVoiceInput {
        HostToVoiceInput::AuthSessionMessage(AuthSessionMessage {
            t: "auth_session".into(),
            access_token,
            expires_at,
            generation: generation as i64,
        })
    }

    pub fn bind_conversation(
        conversation_id: Option<String>,
        realtime_model: Option<String>,
        realtime_voice: Option<String>,
        spoken_replies: bool,
    ) -> HostToVoiceInput {
        HostToVoiceInput::BindConversationMessage(BindConversationMessage {
            t: "bind_conversation".into(),
            conversation_id,
            realtime_model,
            realtime_voice,
            spoken_replies: Some(spoken_replies),
        })
    }

    /// The outcome of a request the spoken conversation handed to a coding conversation.
    /// `kind` is one of `progress`, `say`, `status`, `done`, `failed`; anything else is refused here so
    /// the host never receives a frame it would drop.
    pub fn delegation_update(
        delegation_id: String,
        kind: &str,
        text: String,
    ) -> Option<HostToVoiceInput> {
        let kind = match kind {
            "progress" => DelegationUpdateMessageKind::Progress,
            "say" => DelegationUpdateMessageKind::Say,
            "status" => DelegationUpdateMessageKind::Status,
            "done" => DelegationUpdateMessageKind::Done,
            "failed" => DelegationUpdateMessageKind::Failed,
            _ => return None,
        };
        Some(HostToVoiceInput::DelegationUpdateMessage(
            DelegationUpdateMessage {
                t: "delegation_update".into(),
                delegation_id,
                kind,
                text,
            },
        ))
    }

    /// The most base64 characters one screenshot may carry. The host refuses more.
    pub const MAX_SCREEN_IMAGE_CHARS: usize = 360_000;

    /// A screenshot the person drew on, for the live voice to look at. Refused here when it is empty
    /// or larger than the host accepts, so the host never receives a frame it would drop.
    pub fn screen_image(data: String) -> Option<HostToVoiceInput> {
        if data.is_empty() || data.len() > MAX_SCREEN_IMAGE_CHARS {
            return None;
        }
        Some(HostToVoiceInput::ScreenImageMessage(ScreenImageMessage {
            t: "screen_image".into(),
            mime_type: "image/jpeg".into(),
            data,
        }))
    }

    /// Say one lesson line aloud, word for word. The host answers with `narration` messages.
    pub fn narrate(id: String, text: String) -> HostToVoiceInput {
        HostToVoiceInput::NarrateMessage(NarrateMessage {
            t: "narrate".into(),
            id,
            text,
        })
    }

    /// The answer to a function the voice model called. The host matches it by `call_id`.
    pub fn tool_result(call_id: String, output: String) -> HostToVoiceInput {
        HostToVoiceInput::ToolResultMessage(ToolResultMessage {
            t: "tool_result".into(),
            call_id,
            output,
        })
    }

    pub fn unbind_conversation(conversation_id: String) -> HostToVoiceInput {
        HostToVoiceInput::UnbindConversationMessage(UnbindConversationMessage {
            t: "unbind_conversation".into(),
            conversation_id,
        })
    }

    pub fn set_wake_listening(enabled: bool) -> HostToVoiceInput {
        HostToVoiceInput::SetWakeListeningMessage(SetWakeListeningMessage {
            t: "set_wake_listening".into(),
            enabled,
        })
    }

    pub fn set_spoken_replies(enabled: bool) -> HostToVoiceInput {
        HostToVoiceInput::SetSpokenRepliesMessage(SetSpokenRepliesMessage {
            t: "set_spoken_replies".into(),
            enabled,
        })
    }

    pub fn set_voice(voice: String) -> HostToVoiceInput {
        HostToVoiceInput::SetVoiceMessage(SetVoiceMessage {
            t: "set_voice".into(),
            voice,
        })
    }

    pub fn set_voice_muted(muted: bool) -> HostToVoiceInput {
        HostToVoiceInput::SetVoiceMutedMessage(SetVoiceMutedMessage {
            t: "set_voice_muted".into(),
            muted,
        })
    }
}

impl HostToVoiceInput {
    /// Safe diagnostic label.  Never log full frames because they may carry a
    /// short-lived auth token or confidential audio prompt.
    pub fn safe_label(&self) -> &'static str {
        match self {
            Self::AuthSessionMessage(_) => "auth_session",
            Self::HelloMessage(_) => "hello",
            Self::ShutdownMessage(_) => "shutdown",
            _ => "command",
        }
    }
}

pub fn encode_host_message(message: &HostToVoiceInput) -> String {
    let mut line = serde_json::to_string(message).expect("generated voice message serializes");
    line.push('\n');
    line
}

pub fn decode_voice_input_line(line: &str) -> Result<VoiceInputToHost, serde_json::Error> {
    let value: serde_json::Value = serde_json::from_str(line)?;
    let tag = value.get("t").and_then(serde_json::Value::as_str);
    macro_rules! decode {
        ($message:ty, $variant:ident) => {
            serde_json::from_value::<$message>(value).map(VoiceInputToHost::$variant)
        };
    }
    match tag {
        Some("ready") => decode!(ReadyMessage, ReadyMessage),
        Some("voice_snapshot") => decode!(VoiceSnapshotMessage, VoiceSnapshotMessage),
        Some("level") => decode!(LevelMessage, LevelMessage),
        Some("realtime_session_started") => {
            decode!(RealtimeSessionStartedMessage, RealtimeSessionStartedMessage)
        }
        Some("realtime_session_ended") => {
            decode!(RealtimeSessionEndedMessage, RealtimeSessionEndedMessage)
        }
        Some("realtime_transcript") => {
            decode!(RealtimeTranscriptMessage, RealtimeTranscriptMessage)
        }
        Some("realtime_usage") => decode!(RealtimeUsageMessage, RealtimeUsageMessage),
        Some("narration") => decode!(NarrationMessage, NarrationMessage),
        Some("tool_call") => decode!(ToolCallMessage, ToolCallMessage),
        Some("fatal") => decode!(FatalMessage, FatalMessage),
        Some("auth_token_required") => decode!(AuthTokenRequiredMessage, AuthTokenRequiredMessage),
        Some("unheard_speech") => decode!(UnheardSpeechMessage, UnheardSpeechMessage),
        Some("awaiting_reply") => decode!(AwaitingReplyMessage, AwaitingReplyMessage),
        Some("wake_detected") => decode!(WakeDetectedMessage, WakeDetectedMessage),
        Some("wake_status") => decode!(WakeStatusMessage, WakeStatusMessage),
        Some("dictation_result") => decode!(DictationResultMessage, DictationResultMessage),
        Some("dictation_failed") => decode!(DictationFailedMessage, DictationFailedMessage),
        Some("live_caption") => decode!(LiveCaptionMessage, LiveCaptionMessage),
        _ => Err(serde_json::Error::io(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "unknown voice input protocol message",
        ))),
    }
}

#[cfg(test)]
#[path = "screen_image_tests.rs"]
mod screen_image_tests;
#[cfg(test)]
#[path = "protocol_tests.rs"]
mod tests;
