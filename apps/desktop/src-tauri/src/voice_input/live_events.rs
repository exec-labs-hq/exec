//! Pure translation of live voice messages to the Console's typed events.

use serde_json::{json, Value};

use crate::ipc::{
    EV_VOICE_LESSON_ABORTED, EV_VOICE_LESSON_STEP, EV_VOICE_NARRATION, EV_VOICE_TOOL_CALL,
    EV_VOICE_TRANSCRIPT,
};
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
        VoiceInputToHost::LessonStepMessage(message) => (
            EV_VOICE_LESSON_STEP,
            json!({ "callId": message.call_id, "index": message.index, "title": message.title, "step": message.step }),
        ),
        VoiceInputToHost::LessonAbortedMessage(message) => (
            EV_VOICE_LESSON_ABORTED,
            json!({ "callId": message.call_id }),
        ),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_input::protocol::decode_voice_input_line;

    #[test]
    fn an_aborted_stream_keeps_its_call_identity_in_the_console_event() {
        let message =
            decode_voice_input_line(r#"{"t":"lesson_aborted","call_id":"call-1"}"#).unwrap();
        assert_eq!(
            event(message),
            Some((EV_VOICE_LESSON_ABORTED, json!({ "callId": "call-1" })))
        );
    }
}
