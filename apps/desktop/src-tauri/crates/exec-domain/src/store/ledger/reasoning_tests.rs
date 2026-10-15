//! Reasoning ("thinking") on the ledger seam.
//!
//! Live reasoning is transient like message deltas, and its durable form is an item upsert stored
//! as activity: never message text, so data collection and memory ingest never read it.

use super::*;
use crate::harness_host::protocol::{
    decode, HarnessContentBlockStorageV1, HarnessContentBlockV1, HarnessEvent,
    HarnessEventEnvelope, HarnessHostToHost, ItemUpsertEvent, ItemUpsertEventNormalizedStatus,
};
use crate::store::tests::store_with_conversation;

fn store_with_open_turn() -> Store {
    let store = store_with_conversation();
    store
        .create_conversation_binding(NewConversationBinding {
            id: "codex-1",
            thread_id: "thread-1",
            user_id: "user-1",
            title: "Fix the auth bridge",
            title_source: "generated",
            harness_id: "codex",
            selected_model_id: None,
            adapter_version: None,
            transcript_protocol: "v2",
            now: 100,
        })
        .unwrap();
    store
        .bind_native_session(BindNativeSession {
            user_id: "user-1",
            conversation_id: "codex-1",
            native_session_id: Some("thread_abc"),
            selected_model_id: None,
            adapter_version: None,
            binding_generation: 1,
            terminal_assistant_contract: "required",
            native_reconciliation: "full",
            now: 101,
        })
        .unwrap();
    store
        .begin_user_turn(BeginUserTurn {
            item: AppendItem {
                id: "user-message-1",
                conversation_id: "codex-1",
                user_id: "user-1",
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some("Prepare the migration"),
                payload_json: None,
                now: 200,
            },
            turn: NewTurn {
                id: "turn-1",
                conversation_id: "codex-1",
                user_item_id: "user-message-1",
                native_turn_id: None,
                harness_id: "codex",
                model_id: None,
                adapter_version: None,
                now: 200,
            },
        })
        .unwrap();
    store
}

fn harness_items(store: &Store) -> Vec<LedgerItem> {
    store
        .conversation_timeline("user-1", "codex-1", 0, 10)
        .unwrap()
        .into_iter()
        .filter(|item| item.source == "harness")
        .collect()
}

#[test]
fn a_wire_reasoning_delta_is_forwarded_with_its_kind_and_never_persisted() {
    let store = store_with_open_turn();
    let line = r#"{"t":"event","envelope":{"eventId":"delta-1","sessionId":"codex-1","execTurnId":"turn-1","bindingGeneration":1,"sequence":2,"at":300,"event":{"kind":"reasoning_delta","itemId":"rs-1","text":"Checking the schema"}}}"#;
    let HarnessHostToHost::EventMsg(message) = decode(line).unwrap() else {
        panic!("a reasoning delta must decode as an event frame");
    };

    store
        .append_harness_event("codex-1", &message.envelope, 300)
        .unwrap();

    assert!(
        harness_items(&store).is_empty(),
        "live reasoning is transient"
    );
    let forwarded = serde_json::to_value(&message.envelope.event).unwrap();
    assert_eq!(forwarded["kind"], "reasoning_delta");
}

#[test]
fn a_wire_message_delta_still_keeps_its_kind_and_is_never_persisted() {
    let store = store_with_open_turn();
    let line = r#"{"t":"event","envelope":{"eventId":"delta-2","sessionId":"codex-1","execTurnId":"turn-1","bindingGeneration":1,"sequence":2,"at":300,"event":{"kind":"message_delta","itemId":"msg-1","text":"Hello"}}}"#;
    let HarnessHostToHost::EventMsg(message) = decode(line).unwrap() else {
        panic!("a message delta must decode as an event frame");
    };

    store
        .append_harness_event("codex-1", &message.envelope, 300)
        .unwrap();

    assert!(
        harness_items(&store).is_empty(),
        "live answer text is transient"
    );
    let forwarded = serde_json::to_value(&message.envelope.event).unwrap();
    assert_eq!(forwarded["kind"], "message_delta");
}

#[test]
fn durable_reasoning_is_activity_without_message_text() {
    let store = store_with_open_turn();
    let envelope = HarnessEventEnvelope {
        at: 300,
        binding_generation: Some(1),
        event: HarnessEvent::ItemUpsertEvent(ItemUpsertEvent {
            blocks: vec![HarnessContentBlockV1 {
                block_key: "reasoning".into(),
                complete: true,
                content_model_version: 1,
                label: None,
                media_type: Some("text/plain".into()),
                metadata: None,
                ordinal: 0,
                relation: None,
                revision: 1,
                semantic_type: "assistant.reasoning".into(),
                storage: HarnessContentBlockStorageV1::InlineText {
                    text: "Checking the schema".into(),
                },
            }],
            canonical_key: "turn/turn-1/item/rs-1".into(),
            kind: "item_upsert".into(),
            native_item_id: Some("rs-1".into()),
            native_status: None,
            normalized_status: ItemUpsertEventNormalizedStatus::Succeeded,
            parent_canonical_key: None,
            recovered: None,
            revision: 1,
            semantic_type: "assistant.reasoning".into(),
            title: None,
        }),
        event_id: "upsert:rs-1:1".into(),
        exec_turn_id: Some("turn-1".into()),
        runtime: None,
        sequence: 2,
        session_id: Some("codex-1".into()),
    };

    store
        .append_harness_event("codex-1", &envelope, 300)
        .unwrap();

    let items = harness_items(&store);
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].kind, "activity");
    assert_eq!(
        items[0].text_content, None,
        "reasoning is never message text"
    );
    let payload: serde_json::Value =
        serde_json::from_str(items[0].payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["semanticType"], "assistant.reasoning");
    assert_eq!(
        payload["itemId"], "rs-1",
        "the renderer retires the live tail by this id"
    );
    assert_eq!(items[0].content_blocks.len(), 1);
}
