//! Personal chat memory intake: native provenance, not text heuristics.

use super::personal_memory_intake_fixture::*;
use super::*;
use crate::harness_host::protocol::ItemUpsertEventNormalizedStatus as Status;

#[test]
fn a_human_message_in_a_personal_root_is_queued_once_without_a_project() {
    let store = fixture();
    turn(
        &store,
        "personal",
        "human-1",
        ContentOrigin::HumanProvided,
        "I prefer short answers",
    )
    .unwrap();
    // A replayed boundary is deduplicated by the ledger and must not queue twice.
    turn(
        &store,
        "personal",
        "human-1",
        ContentOrigin::HumanProvided,
        "I prefer short answers",
    )
    .ok();
    let queued = rows(&store);
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].0, "outbox:personal:user:human-1");
    assert_eq!(queued[0].1, "personal");
    assert_eq!(queued[0].2, None);
    assert_eq!(queued[0].3["role"], "user");
    assert_eq!(queued[0].3["event_kind"], "user_prompt");
    assert_eq!(queued[0].3["visible_content"], "I prefer short answers");
}

#[test]
fn generated_relays_workers_and_project_chats_never_become_human_intake() {
    let store = fixture();
    turn(
        &store,
        "personal",
        "relay",
        ContentOrigin::SystemGenerated,
        "Worker report: done",
    )
    .unwrap();
    turn(
        &store,
        "worker",
        "brief",
        ContentOrigin::HumanProvided,
        "brief that looks human",
    )
    .unwrap();
    turn(
        &store,
        "project-chat",
        "project",
        ContentOrigin::HumanProvided,
        "project task",
    )
    .unwrap();
    assert!(rows(&store).is_empty());
}

#[test]
fn only_completed_assistant_text_from_the_root_is_queued_once() {
    let store = fixture();
    turn(
        &store,
        "personal",
        "human-1",
        ContentOrigin::HumanProvided,
        "hello",
    )
    .unwrap();
    turn(
        &store,
        "worker",
        "brief",
        ContentOrigin::SystemGenerated,
        "task",
    )
    .unwrap();
    let text = || vec![block("text", "assistant.text", 0, "Sure, noted.")];
    upsert(
        &store,
        "personal",
        "human-1",
        "a1",
        "assistant.message",
        Status::Working,
        text(),
    );
    assert_eq!(rows(&store).len(), 1, "an unfinished message is not intake");
    upsert(
        &store,
        "personal",
        "human-1",
        "a1",
        "assistant.message",
        Status::Succeeded,
        text(),
    );
    upsert(
        &store,
        "personal",
        "human-1",
        "a1",
        "assistant.message",
        Status::Succeeded,
        text(),
    );
    upsert(
        &store,
        "personal",
        "human-1",
        "r1",
        "assistant.reasoning",
        Status::Succeeded,
        vec![block(
            "reasoning",
            "assistant.reasoning",
            0,
            "secret thinking",
        )],
    );
    upsert(
        &store,
        "personal",
        "human-1",
        "t1",
        "tool.call",
        Status::Succeeded,
        vec![block("out", "tool.output", 0, "file contents")],
    );
    upsert(
        &store,
        "worker",
        "brief",
        "w1",
        "assistant.message",
        Status::Succeeded,
        text(),
    );
    let queued = rows(&store);
    assert_eq!(queued.len(), 2, "{queued:?}");
    let assistant = queued
        .iter()
        .find(|row| row.3["role"] == "assistant")
        .unwrap();
    assert_eq!(assistant.1, "personal");
    assert_eq!(assistant.2, None);
    assert_eq!(assistant.3["visible_content"], "Sure, noted.");
}

#[test]
fn assistant_message_blocks_outside_the_text_allowlist_are_not_conversation_text() {
    let store = fixture();
    turn(
        &store,
        "personal",
        "human-1",
        ContentOrigin::HumanProvided,
        "hello",
    )
    .unwrap();
    upsert(
        &store,
        "personal",
        "human-1",
        "a1",
        "assistant.message",
        Status::Succeeded,
        vec![
            block("later", "assistant.text", 1, " world"),
            block("first", "assistant.text", 0, "hello"),
            block("tool", "tool.output", 2, "LEAKED FILE BODY"),
            block("source", "source.reference", 3, "LEAKED REF"),
        ],
    );
    let queued = rows(&store);
    let assistant = queued
        .iter()
        .find(|row| row.3["role"] == "assistant")
        .unwrap();
    assert_eq!(assistant.3["visible_content"], "hello world");
}

#[test]
fn a_failed_enqueue_never_blocks_the_chat_write() {
    let store = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER refuse_intake BEFORE INSERT ON memory_ingest_outbox
             BEGIN SELECT RAISE(ABORT,'memory unavailable'); END;",
        )
        .unwrap();
    turn(
        &store,
        "personal",
        "human-1",
        ContentOrigin::HumanProvided,
        "hello",
    )
    .unwrap();
    upsert(
        &store,
        "personal",
        "human-1",
        "a1",
        "assistant.message",
        Status::Succeeded,
        vec![block("text", "assistant.text", 0, "answer")],
    );
    let items = store
        .conversation_timeline("user-1", "personal", 0, 10)
        .unwrap();
    assert_eq!(
        items
            .iter()
            .filter(|item| item.kind == "user_message")
            .count(),
        1
    );
    assert_eq!(
        items
            .iter()
            .filter(|item| item.kind == "assistant_message")
            .count(),
        1
    );
    assert!(rows(&store).is_empty());
}
