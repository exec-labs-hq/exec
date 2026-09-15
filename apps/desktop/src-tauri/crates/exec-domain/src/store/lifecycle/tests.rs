use super::super::{artifacts::ArtifactStore, Store};
use super::retention::purge_expired_conversations;
use super::RetentionResult;
use crate::store::{
    ledger::{AppendItem, ContentOrigin, ItemKind, ItemSource},
    tests::store_with_conversation,
};

fn append_searchable_item(store: &Store, id: &str, text: &str) {
    store
        .append_item(AppendItem {
            id,
            conversation_id: "conversation-1",
            user_id: "user-1",
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: None,
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some(text),
            payload_json: None,
            now: 10,
        })
        .unwrap();
}

#[test]
fn health_detects_and_rebuild_repairs_a_missing_search_document() {
    let store = store_with_conversation();
    append_searchable_item(&store, "item-1", "durable search document");
    assert!(store.health_check().unwrap().is_healthy());

    store
        .connection
        .lock()
        .unwrap()
        .execute("DELETE FROM conversation_search_fts", [])
        .unwrap();
    let unhealthy = store.health_check().unwrap();
    assert!(!unhealthy.is_healthy());
    assert_eq!(unhealthy.searchable_items, 1);
    assert_eq!(unhealthy.indexed_items, 0);

    store.rebuild_search_index().unwrap();
    assert!(store.health_check().unwrap().is_healthy());
}

#[test]
fn repository_tombstone_removes_search_visibility_before_retention() {
    let store = store_with_conversation();
    append_searchable_item(&store, "item-1", "remove this searchable history");
    assert_eq!(
        store
            .search_conversation_items("user-1", "searchable", 10)
            .unwrap()
            .len(),
        1
    );

    store
        .soft_delete_repository("user-1", "repository-1")
        .unwrap();
    assert!(store
        .search_conversation_items("user-1", "searchable", 10)
        .unwrap()
        .is_empty());
    assert_eq!(
        store
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM conversation_items WHERE deleted_at IS NOT NULL",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
        1
    );
}

#[test]
fn retention_only_purges_history_that_was_already_tombstoned() {
    let store = store_with_conversation();
    append_searchable_item(&store, "item-1", "keep until deleted");

    let no_op = store.purge_tombstoned_conversations("user-1", 100).unwrap();
    assert_eq!(no_op, RetentionResult::default());

    store
        .soft_delete_repository("user-1", "repository-1")
        .unwrap();
    let purged = store
        .purge_tombstoned_conversations("user-1", i64::MAX)
        .unwrap();
    assert_eq!(purged.conversations, 1);
    assert_eq!(purged.items, 1);
    assert_eq!(
        store
            .connection
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM conversations", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn retention_removes_the_purged_conversation_folder() {
    let store = store_with_conversation();
    let root = std::env::temp_dir().join(format!(
        "exec-retention-artifacts-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let conversation = root.join("conversation-1");
    std::fs::create_dir_all(&conversation).unwrap();
    std::fs::write(conversation.join("tool-output.txt"), b"complete output").unwrap();
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE conversations SET deleted_at=10 WHERE id='conversation-1'",
            [],
        )
        .unwrap();

    let purged = purge_expired_conversations(&store, &ArtifactStore::new(&root), 10).unwrap();

    assert_eq!(purged, 1);
    assert!(!conversation.exists());
    std::fs::remove_dir_all(root).unwrap();
}
