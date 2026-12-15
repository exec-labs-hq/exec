use super::*;

fn project_fixture() -> Store {
    let store = crate::store::tests::store_with_conversation();
    for (id, source, kind, origin, text) in [
        (
            "user-1",
            ItemSource::User,
            ItemKind::UserMessage,
            ContentOrigin::HumanProvided,
            "My favorite planet is Saturn.",
        ),
        (
            "reply-1",
            ItemSource::Harness,
            ItemKind::AssistantMessage,
            ContentOrigin::HarnessGenerated,
            "I will remember Saturn.",
        ),
        (
            "tool-1",
            ItemSource::Harness,
            ItemKind::Activity,
            ContentOrigin::HarnessGenerated,
            "SECRET TOOL OUTPUT",
        ),
    ] {
        store
            .append_item(AppendItem {
                id,
                conversation_id: "conversation-1",
                user_id: "user-1",
                source,
                kind,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: origin,
                rights_basis: "user_authored",
                text_content: Some(text),
                payload_json: None,
                now: 1,
            })
            .unwrap();
    }
    store
}

#[test]
fn project_handoff_keeps_visible_history_and_excludes_tools_and_foreign_accounts() {
    let store = project_fixture();
    assert!(project_context(&store, "user-1", "conversation-1")
        .unwrap()
        .is_empty());

    store
        .update_conversation_engine("user-1", "conversation-1", "copilot", Some("gpt-5"), 2)
        .unwrap();

    let history = project_context(&store, "user-1", "conversation-1").unwrap();
    assert!(history.contains("<exec_conversation_history>"));
    assert!(history.contains("My favorite planet is Saturn."));
    assert!(history.contains("I will remember Saturn."));
    assert!(!history.contains("SECRET TOOL OUTPUT"));
    assert!(project_context(&store, "other", "conversation-1")
        .unwrap()
        .is_empty());
}

#[test]
fn project_handoff_stops_after_completed_turn_and_retriggers_on_second_switch() {
    let store = project_fixture();
    store
        .update_conversation_engine("user-1", "conversation-1", "copilot", None, 2)
        .unwrap();
    assert!(!project_context(&store, "user-1", "conversation-1")
        .unwrap()
        .is_empty());

    // Open a turn on the new engine (sequence 5, after engine_changed at sequence 4).
    store
        .append_item(AppendItem {
            id: "user-2",
            conversation_id: "conversation-1",
            user_id: "user-1",
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: None,
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some("Now remember Jupiter too."),
            payload_json: None,
            now: 3,
        })
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO conversation_turns(id,conversation_id,user_item_id,ordinal,harness_id,started_at,created_at) \
             VALUES('turn-2','conversation-1','user-2',1,'copilot',3,3)",
            [],
        )
        .unwrap();
    // Still pending -> handoff still present.
    assert!(!project_context(&store, "user-1", "conversation-1")
        .unwrap()
        .is_empty());

    // Complete turn-2 with an assistant reply -> handoff stops repeating.
    store
        .append_item(AppendItem {
            id: "reply-2",
            conversation_id: "conversation-1",
            user_id: "user-1",
            source: ItemSource::Harness,
            kind: ItemKind::AssistantMessage,
            native_event_id: None,
            turn_id: Some("turn-2"),
            parent_item_id: None,
            content_origin: ContentOrigin::HarnessGenerated,
            rights_basis: "model_output",
            text_content: Some("Got it, Saturn and Jupiter."),
            payload_json: None,
            now: 4,
        })
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversation_turns SET terminal_state='completed', completed_at=4 WHERE id='turn-2'",
            [],
        )
        .unwrap();
    assert!(project_context(&store, "user-1", "conversation-1")
        .unwrap()
        .is_empty());

    // Second switch (B -> A) re-enables handoff including the new turn's messages.
    store
        .update_conversation_engine("user-1", "conversation-1", "codex", None, 5)
        .unwrap();
    let history = project_context(&store, "user-1", "conversation-1").unwrap();
    assert!(history.contains("My favorite planet is Saturn."));
    assert!(history.contains("Now remember Jupiter too."));
    assert!(history.contains("Got it, Saturn and Jupiter."));
    assert!(!history.contains("SECRET TOOL OUTPUT"));
}
