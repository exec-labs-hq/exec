//! Every reader that hands ledger items to the UI must say who wrote each one.

use super::*;
use crate::store::tests::store_with_conversation;

const TEXT: &str = "EXEC MESSAGE reviewer finished";

fn store_with_exec_written_turn() -> Store {
    let store = store_with_conversation();
    store
        .create_conversation_binding(NewConversationBinding {
            id: "agent-1",
            thread_id: "thread-1",
            user_id: "user-1",
            title: "Review",
            title_source: "generated",
            harness_id: "codex",
            selected_model_id: None,
            adapter_version: None,
            transcript_protocol: "v2",
            now: 100,
        })
        .unwrap();
    store
        .begin_user_turn(BeginUserTurn {
            item: AppendItem {
                id: "item-1",
                conversation_id: "agent-1",
                user_id: "user-1",
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::SystemGenerated,
                rights_basis: "exec_generated",
                text_content: Some(TEXT),
                payload_json: None,
                now: 100,
            },
            turn: NewTurn {
                id: "turn-1",
                conversation_id: "agent-1",
                user_item_id: "item-1",
                native_turn_id: None,
                harness_id: "codex",
                model_id: None,
                adapter_version: None,
                now: 100,
            },
        })
        .unwrap();
    store
}

#[test]
fn every_timeline_reader_reports_the_origin_of_each_item() {
    let store = store_with_exec_written_turn();
    let after = store
        .conversation_timeline("user-1", "agent-1", 0, 10)
        .unwrap();
    let before = store
        .conversation_timeline_before("user-1", "agent-1", None, 10)
        .unwrap();
    let tail = store
        .open_conversation("user-1", "agent-1", 10)
        .unwrap()
        .items;
    let found = store
        .search_conversation_items("user-1", "reviewer", 10)
        .unwrap();

    for (reader, items) in [
        ("after", after),
        ("before", before),
        ("tail", tail),
        ("search", found),
    ] {
        let origins: Vec<&str> = items.iter().map(|i| i.content_origin.as_str()).collect();
        assert_eq!(origins, ["system_generated"], "{reader}");
    }
}

#[test]
fn the_origin_reaches_the_ui_as_content_origin() {
    let store = store_with_exec_written_turn();
    let items = store
        .conversation_timeline("user-1", "agent-1", 0, 10)
        .unwrap();
    let json = serde_json::to_value(&items[0]).unwrap();
    assert_eq!(json["contentOrigin"], "system_generated");
}
