//! A tool item's display label is stored only when it has visible text.
//!
//! OpenCode reports an unnamed MCP tool as an empty title. Stored verbatim, the
//! empty label hid the tool's name in the transcript for good, so the ledger
//! refuses to persist a blank one.

use super::*;

fn upsert_with_title(store: &Store, item: &str, title: Option<&str>, sequence: i64) {
    let envelope = HarnessEventEnvelope {
        at: 300,
        binding_generation: Some(1),
        event: HarnessEvent::ItemUpsertEvent(ItemUpsertEvent {
            blocks: vec![],
            canonical_key: format!("turn/turn-1/item/{item}"),
            kind: "item_upsert".into(),
            native_item_id: Some(item.to_string()),
            native_status: None,
            normalized_status: ItemUpsertEventNormalizedStatus::Succeeded,
            parent_canonical_key: None,
            recovered: None,
            revision: 0,
            semantic_type: "tool.call".into(),
            title: title.map(str::to_string),
        }),
        event_id: format!("upsert:{item}:0"),
        exec_turn_id: Some("turn-1".into()),
        runtime: None,
        sequence,
        session_id: Some("codex-1".into()),
    };
    store
        .append_harness_event("codex-1", &envelope, 300)
        .unwrap();
}

fn stored_label(store: &Store, item: &str) -> Option<String> {
    let connection = store.connection.lock().unwrap();
    connection
        .query_row(
            "SELECT json_extract(i.payload_json, '$.label') FROM conversation_items i \
             JOIN conversation_item_identities d ON d.conversation_item_id = i.id \
             WHERE d.conversation_id='codex-1' AND d.canonical_key=?1",
            [format!("turn/turn-1/item/{item}")],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn a_blank_item_title_is_never_stored_as_an_empty_label() {
    let store = store_with_open_turn();
    upsert_with_title(&store, "empty", Some(""), 2);
    upsert_with_title(&store, "spaces", Some("   "), 3);
    upsert_with_title(&store, "absent", None, 4);
    upsert_with_title(&store, "named", Some("  exec_memory_retrieve "), 5);

    assert_eq!(stored_label(&store, "empty"), None);
    assert_eq!(stored_label(&store, "spaces"), None);
    assert_eq!(stored_label(&store, "absent"), None);
    assert_eq!(
        stored_label(&store, "named").as_deref(),
        Some("exec_memory_retrieve"),
        "a real title is kept, trimmed"
    );
}
