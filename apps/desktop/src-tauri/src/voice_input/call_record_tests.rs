use super::*;

fn started_message(
    conversation: Option<&str>,
    predecessor: Option<&str>,
) -> RealtimeSessionStartedMessage {
    serde_json::from_value(serde_json::json!({
        "t": "realtime_session_started", "realtime_session_id": "s", "provider": "openai",
        "model": "gpt-live-1", "voice": "marin", "surface": "console", "started_at": 5,
        "conversation_id": conversation, "predecessor_id": predecessor, "auth_generation": 41,
    }))
    .unwrap()
}

#[test]
fn a_call_with_no_chat_names_none_and_a_call_in_a_chat_names_it() {
    let tasks = started(&started_message(None, None));
    assert!(tasks.get("conversation_id").is_none(), "{tasks}");
    assert!(tasks.get("predecessor_id").is_none());
    assert_eq!(tasks["kind"], "session_started");
    assert_eq!(tasks["id"], "s");
    assert_eq!(
        tasks["auth_generation"], 41,
        "the actual dial admission reaches the native recorder"
    );

    let chat = started(&started_message(Some("c"), Some("p")));
    assert_eq!(
        (
            chat["conversation_id"].as_str(),
            chat["predecessor_id"].as_str()
        ),
        (Some("c"), Some("p"))
    );
}

#[test]
fn the_end_and_the_usage_carry_exactly_what_the_core_expects() {
    let end: RealtimeSessionEndedMessage = serde_json::from_value(serde_json::json!({
        "t": "realtime_session_ended", "realtime_session_id": "s", "reason": "idle", "ended_at": 9
    }))
    .unwrap();
    assert_eq!(
        ended(&end),
        serde_json::json!({"kind": "session_ended", "id": "s", "reason": "idle", "ended_at": 9})
    );

    let usage_message: RealtimeUsageMessage = serde_json::from_value(serde_json::json!({
        "t": "realtime_usage", "realtime_session_id": "s", "request_id": "r", "provider": "openai",
        "model": "gpt-live-1", "input_tokens": 0, "output_tokens": 0, "cached_read_tokens": 0,
        "audio_input_tokens": 0, "audio_output_tokens": 0, "total_tokens": 0, "created_at": 7,
        "audio_input_ms": 4200
    }))
    .unwrap();
    let value = usage(&usage_message);
    assert_eq!(value["audio_input_ms"], 4200);
    assert_eq!(value["request_id"], "r");
    assert_eq!(value["realtime_session_id"], "s");
    assert!(
        value.get("user_id").is_none(),
        "the person comes from the transport, never the payload"
    );
}

#[test]
fn usage_without_voice_time_records_zero() {
    let message: RealtimeUsageMessage = serde_json::from_value(serde_json::json!({
        "t": "realtime_usage", "realtime_session_id": "s", "request_id": "r", "provider": "openai",
        "model": "m", "input_tokens": 1, "output_tokens": 2, "cached_read_tokens": 0,
        "audio_input_tokens": 0, "audio_output_tokens": 0, "total_tokens": 3, "created_at": 7
    }))
    .unwrap();
    assert_eq!(usage(&message)["audio_input_ms"], 0);
}

#[test]
fn the_core_never_receives_native_admission_metadata() {
    let sent = daemon_payload(started(&started_message(Some("c"), Some("p"))));
    let mut keys: Vec<_> = sent
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "conversation_id",
            "id",
            "kind",
            "model",
            "predecessor_id",
            "provider",
            "started_at",
            "surface",
            "voice"
        ],
        "the core schema denies unknown fields, so auth_generation would be refused: {sent}"
    );
}
