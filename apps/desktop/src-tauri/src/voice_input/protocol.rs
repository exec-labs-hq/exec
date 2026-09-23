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
    empty!(barge_in, BargeInMessage, BargeInMessage, "barge_in");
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
        conversation_id: String,
        realtime_model: Option<String>,
        realtime_voice: Option<String>,
    ) -> HostToVoiceInput {
        HostToVoiceInput::BindConversationMessage(BindConversationMessage {
            t: "bind_conversation".into(),
            conversation_id,
            realtime_model,
            realtime_voice,
        })
    }

    pub fn unbind_conversation(conversation_id: String) -> HostToVoiceInput {
        HostToVoiceInput::UnbindConversationMessage(UnbindConversationMessage {
            t: "unbind_conversation".into(),
            conversation_id,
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
        Some("fatal") => decode!(FatalMessage, FatalMessage),
        Some("auth_token_required") => decode!(AuthTokenRequiredMessage, AuthTokenRequiredMessage),
        _ => Err(serde_json::Error::io(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "unknown voice input protocol message",
        ))),
    }
}
