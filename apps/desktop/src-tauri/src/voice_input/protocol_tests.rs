use super::*;

#[test]
fn aborted_streamed_lessons_are_not_silently_dropped() {
    let line = r#"{"t":"lesson_aborted","call_id":"call-1"}"#;
    assert!(decode_voice_input_line(line).is_ok());
    assert!(decode_voice_input_line(r#"{"t":"lesson_aborted"}"#).is_err());
}

fn encoded(message: &HostToVoiceInput) -> serde_json::Value {
    serde_json::from_str(encode_host_message(message).trim_end()).unwrap()
}

#[test]
fn a_delegation_update_is_written_exactly_as_the_host_reads_it() {
    let message = host::delegation_update("item_1".into(), "done", "Twelve files.".into()).unwrap();
    assert_eq!(
        encoded(&message),
        serde_json::json!({
            "t": "delegation_update",
            "delegation_id": "item_1",
            "kind": "done",
            "text": "Twelve files.",
        })
    );
}

#[test]
fn stopping_the_voice_is_written_exactly_as_the_host_reads_it() {
    assert_eq!(
        encoded(&host::stop_speaking()),
        serde_json::json!({ "t": "stop_speaking" })
    );
}

#[test]
fn every_update_kind_the_host_knows_is_accepted_and_nothing_else() {
    for kind in ["progress", "say", "done", "failed"] {
        assert!(
            host::delegation_update("d".into(), kind, String::new()).is_some(),
            "{kind}"
        );
    }
    for kind in ["", "DONE", "cancel", "done "] {
        assert!(
            host::delegation_update("d".into(), kind, String::new()).is_none(),
            "{kind:?}"
        );
    }
}

#[test]
fn binding_always_says_whether_replies_are_spoken() {
    for spoken in [true, false] {
        let message = host::bind_conversation(Some("c".into()), None, Some("marin".into()), spoken);
        let wire = encoded(&message);
        assert_eq!(wire["spoken_replies"], spoken);
        assert_eq!(wire["realtime_voice"], "marin");
    }
}

#[test]
fn a_call_tied_to_no_chat_binds_without_a_conversation_and_its_messages_decode() {
    let wire = encoded(&host::bind_conversation(None, None, None, true));
    assert!(
        wire.get("conversation_id").is_none(),
        "no conversation is invented: {wire}"
    );
    assert_eq!(wire["spoken_replies"], true);

    let started = r#"{"t":"realtime_session_started","realtime_session_id":"s","provider":"openai","model":"gpt-live-1","voice":"marin","surface":"console","started_at":1}"#;
    let Ok(VoiceInputToHost::RealtimeSessionStartedMessage(started)) =
        decode_voice_input_line(started)
    else {
        panic!("not a session start");
    };
    assert_eq!(started.conversation_id, None);

    let request = r#"{"t":"realtime_transcript","realtime_session_id":"s","message_id":"s:request:d","text":"open my notes","created_at":5,"delegation_id":"d"}"#;
    let Ok(VoiceInputToHost::RealtimeTranscriptMessage(request)) = decode_voice_input_line(request)
    else {
        panic!("not a transcript");
    };
    assert_eq!(
        (request.conversation_id, request.delegation_id.as_deref()),
        (None, Some("d"))
    );
}

#[test]
fn a_request_from_the_spoken_conversation_decodes_with_its_delegation() {
    let line = r#"{"t":"realtime_transcript","conversation_id":"c","realtime_session_id":"s","message_id":"s:request:d","text":"how many files","created_at":5,"delegation_id":"d"}"#;
    let Ok(VoiceInputToHost::RealtimeTranscriptMessage(message)) = decode_voice_input_line(line)
    else {
        panic!("not a transcript");
    };
    assert_eq!(message.delegation_id.as_deref(), Some("d"));
    assert_eq!(message.text, "how many files");
}

#[test]
fn a_plain_transcript_has_no_delegation() {
    let line = r#"{"t":"realtime_transcript","conversation_id":"c","realtime_session_id":"s","message_id":"m","text":"hi","created_at":5}"#;
    let Ok(VoiceInputToHost::RealtimeTranscriptMessage(message)) = decode_voice_input_line(line)
    else {
        panic!("not a transcript");
    };
    assert_eq!(message.delegation_id, None);
}

#[test]
fn speaking_is_a_state_the_host_can_report() {
    let line = r#"{"t":"voice_snapshot","state":"speaking","muted":false,"hands_free":false}"#;
    let Ok(VoiceInputToHost::VoiceSnapshotMessage(message)) = decode_voice_input_line(line) else {
        panic!("not a snapshot");
    };
    assert!(matches!(message.state, VoiceInputState::Speaking));
}

#[test]
fn a_call_that_is_up_between_turns_is_a_state_the_host_can_report() {
    let line = r#"{"t":"voice_snapshot","state":"connected","muted":true,"hands_free":false}"#;
    let Ok(VoiceInputToHost::VoiceSnapshotMessage(message)) = decode_voice_input_line(line) else {
        panic!("not a snapshot");
    };
    assert!(matches!(message.state, VoiceInputState::Connected));
    assert!(message.muted);
}

#[test]
fn every_host_state_maps_to_one_app_state_and_only_an_open_microphone_has_a_mode() {
    use crate::state::{Mode, SessionState};
    use crate::voice_input::bridge::session_for;
    assert_eq!(
        session_for(VoiceInputState::Idle, false),
        (SessionState::Idle, None)
    );
    assert_eq!(
        session_for(VoiceInputState::Speaking, false),
        (SessionState::Speaking, None)
    );
    assert_eq!(
        session_for(VoiceInputState::Thinking, false),
        (SessionState::Thinking, None)
    );
    assert_eq!(
        session_for(VoiceInputState::Connected, false),
        (SessionState::OnCall, None)
    );
    assert_eq!(
        session_for(VoiceInputState::Error, false),
        (SessionState::Error, None)
    );
    assert_eq!(
        session_for(VoiceInputState::Listening, false),
        (SessionState::PttCapture, Some(Mode::PushToTalk))
    );
    assert_eq!(
        session_for(VoiceInputState::Locked, false),
        (SessionState::HandsfreeLocked, Some(Mode::HandsFree))
    );
    assert_eq!(
        session_for(VoiceInputState::Arming, false),
        (SessionState::PttArming, Some(Mode::PushToTalk))
    );
}

#[test]
fn hands_free_keeps_its_mode_while_the_voice_speaks_or_works() {
    use crate::state::{Mode, SessionState};
    use crate::voice_input::bridge::session_for;
    assert_eq!(
        session_for(VoiceInputState::Speaking, true),
        (SessionState::Speaking, Some(Mode::HandsFree))
    );
    assert_eq!(
        session_for(VoiceInputState::Thinking, true),
        (SessionState::Thinking, Some(Mode::HandsFree))
    );
    let line = r#"{"t":"voice_snapshot","state":"arming","muted":false,"hands_free":false}"#;
    assert!(matches!(
        decode_voice_input_line(line),
        Ok(VoiceInputToHost::VoiceSnapshotMessage(_))
    ));
    assert!(matches!(
        decode_voice_input_line(r#"{"t":"unheard_speech"}"#),
        Ok(VoiceInputToHost::UnheardSpeechMessage(_))
    ));
    assert!(matches!(
        decode_voice_input_line(r#"{"t":"awaiting_reply"}"#),
        Ok(VoiceInputToHost::AwaitingReplyMessage(_))
    ));
}

#[test]
fn voice_time_rides_on_the_usage_record() {
    let line = r#"{"t":"realtime_usage","realtime_session_id":"s","request_id":"s:voice","provider":"openai","model":"gpt-live-1","input_tokens":0,"output_tokens":0,"cached_read_tokens":0,"audio_input_tokens":0,"audio_output_tokens":0,"total_tokens":0,"created_at":9,"audio_input_ms":14000}"#;
    let Ok(VoiceInputToHost::RealtimeUsageMessage(message)) = decode_voice_input_line(line) else {
        panic!("not usage");
    };
    assert_eq!(message.audio_input_ms, Some(14_000));
}

#[test]
fn usage_from_a_provider_that_reports_tokens_still_decodes() {
    let line = r#"{"t":"realtime_usage","realtime_session_id":"s","request_id":"r","provider":"openai","model":"gpt-realtime","input_tokens":1,"output_tokens":2,"cached_read_tokens":0,"audio_input_tokens":0,"audio_output_tokens":0,"total_tokens":3,"created_at":9}"#;
    let Ok(VoiceInputToHost::RealtimeUsageMessage(message)) = decode_voice_input_line(line) else {
        panic!("not usage");
    };
    assert_eq!(message.audio_input_ms, None);
}

#[test]
fn spoken_replies_can_be_switched_on_the_bound_conversation() {
    for enabled in [true, false] {
        assert_eq!(
            encoded(&host::set_spoken_replies(enabled)),
            serde_json::json!({ "t": "set_spoken_replies", "enabled": enabled })
        );
    }
}

#[test]
fn a_new_voice_is_one_message_to_the_host() {
    assert_eq!(
        encoded(&host::set_voice("marin".into())),
        serde_json::json!({ "t": "set_voice", "voice": "marin" })
    );
}

#[test]
fn hanging_up_is_one_bare_message_to_the_host() {
    assert_eq!(
        encoded(&host::end_call()),
        serde_json::json!({ "t": "end_call" })
    );
}

#[test]
fn a_lesson_line_is_written_exactly_as_the_host_reads_it() {
    assert_eq!(
        encoded(&host::narrate("s1".into(), "This side is B.".into())),
        serde_json::json!({ "t": "narrate", "id": "s1", "text": "This side is B." })
    );
}

#[test]
fn every_narration_phase_the_host_reports_is_decoded_from_its_line_and_keeps_its_wire_name() {
    // Through the same function the bridge reads each line with, not a derived decoder: that
    // function names every message it accepts, and a message it does not name is silently dropped.
    for phase in ["started", "ended", "interrupted", "skipped"] {
        let line = format!(r#"{{"t":"narration","id":"s1","phase":"{phase}"}}"#);
        let VoiceInputToHost::NarrationMessage(message) = decode_voice_input_line(&line).unwrap()
        else {
            panic!("not a narration");
        };
        assert_eq!(message.id, "s1");
        assert_eq!(serde_json::to_value(message.phase).unwrap(), phase);
    }
    assert!(decode_voice_input_line(r#"{"t":"narration","id":"s","phase":"paused"}"#).is_err());
}

#[test]
fn a_function_answer_is_written_exactly_as_the_host_reads_it() {
    assert_eq!(
        encoded(&host::tool_result("call_1".into(), r#"{"ok":true}"#.into())),
        serde_json::json!({ "t": "tool_result", "call_id": "call_1", "output": "{\"ok\":true}" })
    );
}

#[test]
fn a_function_call_and_a_lesson_step_are_decoded_from_their_lines() {
    // Through the function the bridge reads each line with: a message it does not name is dropped.
    let line = r#"{"t":"tool_call","call_id":"c1","name":"switch_project","arguments":"{\"project\":\"exec\"}"}"#;
    let VoiceInputToHost::ToolCallMessage(call) = decode_voice_input_line(line).unwrap() else {
        panic!("not a tool call");
    };
    assert_eq!(
        (
            call.call_id.as_str(),
            call.name.as_str(),
            call.arguments.as_str()
        ),
        ("c1", "switch_project", r#"{"project":"exec"}"#)
    );

    let line = r#"{"t":"lesson_step","call_id":"c2","index":1,"title":"Loops","step":"{}"}"#;
    let VoiceInputToHost::LessonStepMessage(step) = decode_voice_input_line(line).unwrap() else {
        panic!("not a lesson step");
    };
    assert_eq!((step.index, step.title.as_deref()), (1, Some("Loops")));

    // The title is optional, because the model may not have written it yet.
    let line = r#"{"t":"lesson_step","call_id":"c2","index":0,"step":"{}"}"#;
    assert!(decode_voice_input_line(line).is_ok());
    assert!(decode_voice_input_line(r#"{"t":"tool_call","call_id":"c1"}"#).is_err());
}
