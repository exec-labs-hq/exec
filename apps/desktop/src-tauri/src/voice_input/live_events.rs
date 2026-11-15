//! Pure translation of live voice messages to the Console's typed events.

use serde_json::{json, Value};

use crate::ipc::{EV_VOICE_NARRATION, EV_VOICE_TOOL_CALL, EV_VOICE_TRANSCRIPT};
use crate::voice_input::protocol::VoiceInputToHost;

pub(super) fn event(message: VoiceInputToHost) -> Option<(&'static str, Value)> {
    Some(match message {
        VoiceInputToHost::RealtimeTranscriptMessage(message) => (
            EV_VOICE_TRANSCRIPT,
            json!({
                "messageId": message.message_id, "text": message.text,
                "createdAt": message.created_at, "conversationId": message.conversation_id,
                "delegationId": message.delegation_id,
            }),
        ),
        VoiceInputToHost::NarrationMessage(message) => (
            EV_VOICE_NARRATION,
            json!({ "id": message.id, "phase": message.phase }),
        ),
        VoiceInputToHost::ToolCallMessage(message) => (
            EV_VOICE_TOOL_CALL,
            json!({ "callId": message.call_id, "name": message.name, "arguments": message.arguments }),
        ),
        _ => return None,
    })
}
