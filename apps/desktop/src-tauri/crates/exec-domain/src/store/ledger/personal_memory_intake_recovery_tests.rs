//! Personal memory intake: legacy path closed, answer provenance, and recovery.

use super::personal_memory_intake_fixture::*;
use super::*;
use crate::harness_host::protocol::{
    ItemUpsertEventNormalizedStatus as Status, MessageCompletedEvent, TurnEvent,
};

fn legacy(store: &Store, conversation: &str, turn_id: &str, id: &str, event: HarnessEvent) {
    let envelope = HarnessEventEnvelope {
        event_id: id.into(),
        session_id: Some(conversation.into()),
        binding_generation: Some(1),
        exec_turn_id: Some(turn_id.into()),
        runtime: None,
        sequence: 5,
        at: 300,
        event,
    };
    store
        .append_harness_event(conversation, &envelope, 300)
        .unwrap();
}

fn legacy_events(store: &Store, conversation: &str, turn_id: &str) {
    legacy(
        store,
        conversation,
        turn_id,
        &format!("{conversation}-message"),
        HarnessEvent::MessageCompletedEvent(MessageCompletedEvent {
            item_id: "m".into(),
            kind: "message_completed".into(),
            text: "legacy assistant text".into(),
        }),
    );
    legacy(
        store,
        conversation,
        turn_id,
        &format!("{conversation}-turn"),
        HarnessEvent::TurnEvent(TurnEvent {
            kind: "turn".into(),
            native_turn_id: format!("native-{conversation}"),
            status: TurnEventStatus::Completed,
        }),
    );
}

#[test]
fn the_legacy_outbox_path_is_closed_for_personal_chats_and_open_for_projects() {
    let store = fixture();
    for (chat, turn_id) in [("personal", "p1"), ("worker", "w1"), ("project-chat", "c1")] {
        turn(
            &store,
            chat,
            turn_id,
            ContentOrigin::SystemGenerated,
            "task",
        )
        .unwrap();
        legacy_events(&store, chat, turn_id);
    }
    let queued = rows(&store);
    assert!(!queued.is_empty(), "project chats keep their legacy ingest");
    let personal_scope = ["personal", "worker"];
    assert!(queued
        .iter()
        .all(|row| !personal_scope.contains(&row.1.as_str())));
    assert_eq!(
        queued
            .iter()
            .filter(|row| row.3["role"] == "assistant")
            .count(),
        1
    );
}

#[test]
fn only_an_answer_to_a_person_is_queued_not_a_reply_to_a_generated_relay() {
    let store = fixture();
    let text = || vec![block("text", "assistant.text", 0, "Here is the summary.")];
    turn(
        &store,
        "personal",
        "relay",
        ContentOrigin::SystemGenerated,
        "Worker report",
    )
    .unwrap();
    upsert(
        &store,
        "personal",
        "relay",
        "a1",
        "assistant.message",
        Status::Succeeded,
        text(),
    );
    assert!(
        rows(&store).is_empty(),
        "a paraphrase of a report is not a second experience"
    );

    turn(
        &store,
        "personal",
        "human",
        ContentOrigin::HumanProvided,
        "hello",
    )
    .unwrap();
    refuse_intake(&store);
    upsert(
        &store,
        "personal",
        "human",
        "a2",
        "assistant.message",
        Status::Succeeded,
        text(),
    );
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversation_items SET content_origin='system_generated' \
             WHERE kind='assistant_message' AND turn_id='human'",
            [],
        )
        .unwrap();
    allow_intake(&store);
    upsert(
        &store,
        "personal",
        "human",
        "a2",
        "assistant.message",
        Status::Succeeded,
        text(),
    );
    assert!(rows(&store).iter().all(|row| row.3["role"] != "assistant"));
}

fn refuse_intake(store: &Store) {
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER refuse_intake BEFORE INSERT ON memory_ingest_outbox
             BEGIN SELECT RAISE(ABORT,'memory unavailable'); END;",
        )
        .unwrap();
}

fn allow_intake(store: &Store) {
    store
        .lock_connection()
        .unwrap()
        .execute_batch("DROP TRIGGER refuse_intake;")
        .unwrap();
}

fn requested(store: &Store, id: &str) -> RequestedSendState {
    store
        .begin_requested_user_turn(
            BeginUserTurn {
                item: AppendItem {
                    id,
                    conversation_id: "personal",
                    user_id: "user-1",
                    source: ItemSource::User,
                    kind: ItemKind::UserMessage,
                    native_event_id: None,
                    turn_id: None,
                    parent_item_id: None,
                    content_origin: ContentOrigin::HumanProvided,
                    rights_basis: "user_authored",
                    text_content: Some("I prefer short answers"),
                    payload_json: None,
                    now: 200,
                },
                turn: NewTurn {
                    id,
                    conversation_id: "personal",
                    user_item_id: id,
                    native_turn_id: None,
                    harness_id: "codex",
                    model_id: None,
                    adapter_version: None,
                    now: 200,
                },
            },
            &[],
            id,
            "body-hash",
        )
        .unwrap()
}

#[test]
fn a_replayed_send_recovers_a_human_enqueue_that_failed_once() {
    let store = fixture();
    refuse_intake(&store);
    requested(&store, "send-1");
    assert!(rows(&store).is_empty());
    allow_intake(&store);
    requested(&store, "send-1");
    requested(&store, "send-1");
    let queued = rows(&store);
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].0, "outbox:personal:user:send-1");
    assert_eq!(queued[0].3["occurred_at"], 200);
}

#[test]
fn a_later_update_recovers_an_assistant_enqueue_that_failed_once() {
    let store = fixture();
    turn(
        &store,
        "personal",
        "human",
        ContentOrigin::HumanProvided,
        "hello",
    )
    .unwrap();
    let text = || vec![block("text", "assistant.text", 0, "answer")];
    refuse_intake(&store);
    upsert(
        &store,
        "personal",
        "human",
        "a1",
        "assistant.message",
        Status::Succeeded,
        text(),
    );
    allow_intake(&store);
    upsert(
        &store,
        "personal",
        "human",
        "a1",
        "assistant.message",
        Status::Succeeded,
        text(),
    );
    upsert(
        &store,
        "personal",
        "human",
        "a1",
        "assistant.message",
        Status::Succeeded,
        text(),
    );
    let assistant: Vec<_> = rows(&store)
        .into_iter()
        .filter(|row| row.3["role"] == "assistant")
        .collect();
    assert_eq!(assistant.len(), 1);
}
