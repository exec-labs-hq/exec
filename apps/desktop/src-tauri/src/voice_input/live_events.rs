//! Pure translation of live voice messages to the Console's typed events.

use serde_json::{json, Value};

use crate::ipc::{EV_VOICE_CAPTION, EV_VOICE_NARRATION, EV_VOICE_TOOL_CALL, EV_VOICE_TRANSCRIPT};
use crate::screen::ink::Drawing;
use crate::voice_input::protocol::VoiceInputToHost;

/// `drawing` is asked for only when the transcript is a request handed to the coding agent, and
/// then names the picture the person drew on for it, if they did.
pub(super) fn event(
    message: VoiceInputToHost,
    drawing: impl FnOnce() -> Option<Drawing>,
) -> Option<(&'static str, Value)> {
    Some(match message {
        VoiceInputToHost::RealtimeTranscriptMessage(message)
            if message.history_only != Some(true) =>
        {
            let drawing = message.delegation_id.is_some().then(drawing).flatten();
            (
                EV_VOICE_TRANSCRIPT,
                json!({
                    "messageId": message.message_id, "text": message.text,
                    "createdAt": message.created_at, "conversationId": message.conversation_id,
                    "delegationId": message.delegation_id, "drawing": drawing,
                }),
            )
        }
        VoiceInputToHost::NarrationMessage(message) => (
            EV_VOICE_NARRATION,
            json!({ "id": message.id, "phase": message.phase }),
        ),
        VoiceInputToHost::ToolCallMessage(message) => (
            EV_VOICE_TOOL_CALL,
            json!({ "callId": message.call_id, "name": message.name, "arguments": message.arguments }),
        ),
        VoiceInputToHost::LiveCaptionMessage(message) => (
            EV_VOICE_CAPTION,
            json!({
                "sessionId": message.realtime_session_id,
                "role": message.role,
                "delta": message.delta,
            }),
        ),
        _ => return None,
    })
}

/// One microphone level for the waveform. The host sends 0..1; the page draws peaks, so the one
/// value stands for every bar.
pub(super) fn emit_level(app: &tauri::AppHandle, level: f64) {
    let rms = level.clamp(0.0, 1.0) as f32;
    crate::ipc::emit_all(
        app,
        crate::ipc::EV_AUDIO_LEVEL,
        crate::ipc::AudioLevel {
            rms,
            peaks: vec![rms; 8],
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_input::protocol::decode_voice_input_line;
    use std::cell::Cell;

    fn transcript(delegation: Option<&str>) -> VoiceInputToHost {
        let extra = delegation.map_or(String::new(), |d| format!(r#","delegation_id":"{d}""#));
        let line = format!(
            r#"{{"t":"realtime_transcript","conversation_id":"c","realtime_session_id":"s","message_id":"m","text":"fix this","created_at":5{extra}}}"#
        );
        decode_voice_input_line(&line).unwrap()
    }

    fn drawing() -> Drawing {
        Drawing {
            path: "/Users/me/exec/overlay-drawings/drawing-1.jpg".into(),
            app: "Cursor".into(),
            window: "auth.ts".into(),
            display: "display 1 of 2".into(),
            tool: Some(crate::screen::ink::ScreenTool::Pencil),
        }
    }

    #[test]
    fn a_request_for_the_agent_carries_the_picture_drawn_on_for_it() {
        let (name, payload) = event(transcript(Some("d")), || Some(drawing())).unwrap();
        assert_eq!(name, EV_VOICE_TRANSCRIPT);
        assert_eq!(payload["delegationId"], "d");
        assert_eq!(
            payload["drawing"]["path"],
            "/Users/me/exec/overlay-drawings/drawing-1.jpg"
        );
        assert_eq!(payload["drawing"]["display"], "display 1 of 2");
        assert_eq!(payload["drawing"]["tool"], "pencil");
    }

    // Wrong outcome: dictation or a plain reply using up the picture meant for the next request.
    #[test]
    fn a_plain_transcript_never_asks_for_the_picture() {
        let asked = Cell::new(false);
        let (_, payload) = event(transcript(None), || {
            asked.set(true);
            Some(drawing())
        })
        .unwrap();
        assert!(!asked.get());
        assert!(payload["drawing"].is_null());
    }

    #[test]
    fn a_history_only_transcript_never_reaches_chat_delivery() {
        let message = decode_voice_input_line(
            r#"{"t":"realtime_transcript","conversation_id":"old-chat","realtime_session_id":"s","message_id":"m","text":"previously spoken","created_at":5,"history_only":true}"#,
        ).unwrap();
        assert!(event(message, || panic!(
            "history-only text must not take the drawing"
        ))
        .is_none());
    }

    #[test]
    fn a_request_with_no_drawing_carries_no_picture() {
        let (_, payload) = event(transcript(Some("d")), || None).unwrap();
        assert!(payload["drawing"].is_null());
    }

    #[test]
    fn a_live_caption_maps_to_voice_caption_without_taking_the_drawing() {
        let asked = Cell::new(false);
        let message = decode_voice_input_line(
            r#"{"t":"live_caption","realtime_session_id":"s1","role":"user","delta":"Hey, hello"}"#,
        )
        .unwrap();
        let (name, payload) = event(message, || {
            asked.set(true);
            Some(drawing())
        })
        .unwrap();
        assert!(!asked.get());
        assert_eq!(name, EV_VOICE_CAPTION);
        assert_eq!(payload["role"], "user");
        assert_eq!(payload["delta"], "Hey, hello");
    }
}
