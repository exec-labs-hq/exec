use super::*;
use crate::store::{
    ledger::{AppendItem, ContentOrigin, ItemKind, ItemSource},
    tests::store_with_conversation,
    Store,
};

fn append(store: &Store, id: &str, text: &str, now: i64) {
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
            now,
        })
        .unwrap();
}

struct Accepting;
impl CollectionIngestionClient for Accepting {
    fn submit(&self, upload: &PendingCollectionUpload) -> Result<String, String> {
        Ok(format!("receipt-{}", upload.payload_sha256))
    }
}

struct Failing;
impl CollectionIngestionClient for Failing {
    fn submit(&self, _: &PendingCollectionUpload) -> Result<String, String> {
        Err("server detail must not persist".into())
    }
}

#[test]
fn local_only_history_never_creates_an_outbox_row() {
    let store = store_with_conversation();
    append(&store, "item-1", "keep this local", 10);
    assert!(store.pending_collection_uploads(10, 10).unwrap().is_empty());
}

#[test]
fn opt_in_snapshots_future_items_and_delivers_each_version_once() {
    let store = store_with_conversation();
    store
        .enable_repository_sharing("user-1", "repository-1", 10)
        .unwrap();
    append(&store, "item-1", "share this future task", 11);
    let pending = store.pending_collection_uploads(11, 10).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].envelope.repository_id, "repository-1");
    assert!(!pending[0].envelope.text_content.contains("/tmp"));
    assert_eq!(
        store.drain_collection_outbox(&Accepting, 12, 10).unwrap(),
        1
    );
    assert_eq!(
        store.drain_collection_outbox(&Accepting, 13, 10).unwrap(),
        0
    );
}

#[test]
fn disabling_revokes_pending_records_and_stops_the_next_append() {
    let store = store_with_conversation();
    store
        .enable_repository_sharing("user-1", "repository-1", 10)
        .unwrap();
    append(&store, "item-1", "first shared task", 11);
    assert_eq!(store.drain_collection_outbox(&Failing, 12, 10).unwrap(), 0);
    assert!(store.pending_collection_uploads(12, 10).unwrap().is_empty());
    assert_eq!(store.pending_collection_uploads(72, 10).unwrap().len(), 1);
    store
        .disable_repository_sharing("user-1", "repository-1", 73)
        .unwrap();
    append(&store, "item-2", "must remain local", 74);
    assert!(store.pending_collection_uploads(74, 10).unwrap().is_empty());
}

#[test]
fn credential_shaped_text_is_kept_local_even_after_opt_in() {
    let store = store_with_conversation();
    store
        .enable_repository_sharing("user-1", "repository-1", 10)
        .unwrap();
    append(&store, "item-1", "token ghp_abcdefghijklmnopqrstuvwxyz", 11);
    assert!(store.pending_collection_uploads(11, 10).unwrap().is_empty());
}

#[test]
fn repository_statuses_are_owned_and_reflect_an_immediate_disable() {
    let store = store_with_conversation();
    assert_eq!(
        store.repository_sharing_statuses("user-1").unwrap(),
        vec![RepositorySharingStatus {
            repository_id: "repository-1".into(),
            mode: RepositorySharingMode::LocalOnly,
            policy_id: None,
            effective_at: None,
        }]
    );
    store
        .enable_repository_sharing("user-1", "repository-1", 10)
        .unwrap();
    assert_eq!(
        store.repository_sharing_statuses("user-1").unwrap()[0].mode,
        RepositorySharingMode::ShareForImprovement
    );
    store
        .disable_repository_sharing("user-1", "repository-1", 11)
        .unwrap();
    assert_eq!(
        store.repository_sharing_statuses("user-1").unwrap()[0].mode,
        RepositorySharingMode::LocalOnly
    );
}
