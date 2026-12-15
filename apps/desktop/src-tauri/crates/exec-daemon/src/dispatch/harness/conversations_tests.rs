use super::{decode, EngineUpdateArgs, SnapshotArgs, VoiceDigestArgs};

#[test]
fn conversation_engine_update_uses_snake_case_and_rejects_unknown_fields() {
    let args: EngineUpdateArgs = decode(serde_json::json!({
        "conversation_id": "conversation-1",
        "harness_id": "copilot",
        "model_id": "gpt-5",
    }))
    .expect("engine update payload must decode");
    assert_eq!(args.conversation_id, "conversation-1");
    assert_eq!(args.harness_id, "copilot");
    assert_eq!(args.model_id.as_deref(), Some("gpt-5"));
    assert!(decode::<EngineUpdateArgs>(serde_json::json!({
        "conversationId": "conversation-1",
        "harnessId": "copilot"
    }))
    .is_err());
}

#[test]
fn desktop_conversation_snapshots_use_the_established_snake_case_keys() {
    let args: SnapshotArgs = decode(serde_json::json!({
        "conversation_id": "conversation-1",
        "after_sequence": 42,
        "before_sequence": null,
        "limit": 100,
    }))
    .expect("the desktop conversation snapshot must decode");

    assert_eq!(args.conversation_id, "conversation-1");
    assert_eq!(args.after_sequence, Some(42));
    assert!(decode::<SnapshotArgs>(serde_json::json!({
        "conversationId": "conversation-1"
    }))
    .is_err());
}

// Wrong outcome: a caller naming whose tasks to read. The person always comes from the authenticated
// transport, so a payload carrying one is refused rather than trusted.
#[test]
fn the_voice_digest_takes_only_an_optional_task_name_and_never_a_person() {
    assert_eq!(
        decode::<VoiceDigestArgs>(serde_json::json!({}))
            .unwrap()
            .about,
        None
    );
    let named = decode::<VoiceDigestArgs>(serde_json::json!({ "about": "billing" })).unwrap();
    assert_eq!(named.about.as_deref(), Some("billing"));
    for smuggled in [
        serde_json::json!({ "user_id": "someone-else" }),
        serde_json::json!({ "about": "x", "limit": 500 }),
    ] {
        assert!(decode::<VoiceDigestArgs>(smuggled).is_err());
    }
}
