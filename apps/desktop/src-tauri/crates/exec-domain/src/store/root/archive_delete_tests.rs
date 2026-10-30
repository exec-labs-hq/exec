use crate::store::ledger::{AppendItem, ContentOrigin, ItemKind, ItemSource};
use crate::store::tests::store_with_conversation;

fn fixture() -> crate::store::Store {
    let store = store_with_conversation();
    store
        .append_item(AppendItem {
            id: "item-1",
            conversation_id: "conversation-1",
            user_id: "user-1",
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: Some("event-1"),
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some("delete archive history"),
            payload_json: None,
            now: 10,
        })
        .unwrap();
    store.lock_connection().unwrap().execute_batch("INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('other','repository-1','user-1','Other',1,1,1,'other','/tmp/other'); INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at,deleted_at) VALUES('other-chat','other','user-1','Other','codex','generated','ready',1,1,2);").unwrap();
    store.mark_thread_archiving("user-1", "thread-1").unwrap();
    store
        .finish_missing_thread_archive("user-1", "thread-1", 20)
        .unwrap();
    store
}

#[test]
fn permanent_archive_purge_removes_owned_history_search_and_outbox_but_keeps_other_tombstones() {
    let store = fixture();
    store.lock_connection().unwrap().execute_batch("INSERT INTO memory_ingest_outbox(id,harness_id,native_session_id,event_kind,payload_json,enqueued_at) VALUES('outbox:event-1','codex','native-1','user_message','{}',1),('outbox:completion:event-1','codex','native-1','completion','{}',1),('keep','codex','native-2','user_message','{}',1);").unwrap();
    store
        .purge_archived_thread("user-1", "thread-1", true)
        .unwrap();
    assert!(store
        .archived_thread("user-1", "thread-1")
        .unwrap()
        .is_some());
    store
        .purge_archived_thread("user-1", "thread-1", false)
        .unwrap();
    let c = store.lock_connection().unwrap();
    for table in [
        "conversation_items",
        "conversation_search_fts",
        "conversation_turns",
    ] {
        let n: i64 = c
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0);
    }
    assert_eq!(
        c.query_row(
            "SELECT COUNT(*) FROM conversations WHERE id='other-chat'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM repositories", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM memory_ingest_outbox", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(c
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .query([])
        .unwrap()
        .next()
        .unwrap()
        .is_none());
}

// A fence is keyed by worktree, not by a foreign key to the thread, so deleting
// the thread must delete its fence itself or the row outlives its worktree.
#[test]
fn permanent_archive_purge_removes_the_threads_write_lease_fence_only() {
    let store = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO worktree_write_lease_fences(worktree_key,last_fence,updated_at_ms)
             VALUES('thread-1',4,1),('other',2,1);",
        )
        .unwrap();

    store
        .purge_archived_thread("user-1", "thread-1", false)
        .unwrap();

    let fences: Vec<String> = store
        .lock_connection()
        .unwrap()
        .prepare("SELECT worktree_key FROM worktree_write_lease_fences ORDER BY 1")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(fences, ["other"]);
}

#[test]
fn permanent_archive_purge_denies_wrong_owner_and_active_threads_without_mutation() {
    let store = fixture();
    assert!(store
        .purge_archived_thread("other-user", "thread-1", false)
        .is_err());
    assert!(store
        .purge_archived_thread("user-1", "other", false)
        .is_err());
    assert!(store
        .archived_thread("user-1", "thread-1")
        .unwrap()
        .is_some());
    assert!(store.thread("user-1", "other").unwrap().is_some());
}

#[test]
fn permanent_archive_purge_preflight_preserves_source_when_surviving_chat_references_artifact() {
    let store = fixture();
    store.lock_connection().unwrap().execute_batch("INSERT INTO artifact_objects(id,user_id,conversation_id,sha256,byte_count,media_type,classification,storage_path,created_at) VALUES('artifact-1','user-1','conversation-1','digest',1,'text/plain','tool_output','/private/chat/file',1); INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,rights_basis,ingestion_policy_version,created_at) VALUES('other-item','other-chat','user-1',1,'user','user_message','human_provided','user_authored',1,1); INSERT INTO conversation_item_artifacts(id,conversation_item_id,artifact_id,relation,created_at) VALUES('link-1','other-item','artifact-1','attachment',1);").unwrap();
    assert!(store
        .purge_archived_thread("user-1", "thread-1", true)
        .is_err());
    let c = store.lock_connection().unwrap();
    assert_eq!(
        c.query_row(
            "SELECT COUNT(*) FROM conversation_items WHERE id='item-1'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM artifact_objects", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn permanent_archive_purge_keeps_outbox_for_native_event_used_by_surviving_chat() {
    let store = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET deleted_at=NULL WHERE id='other-chat'",
            [],
        )
        .unwrap();
    store
        .append_item(AppendItem {
            id: "other-item",
            conversation_id: "other-chat",
            user_id: "user-1",
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: Some("event-1"),
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some("shared native history"),
            payload_json: None,
            now: 10,
        })
        .unwrap();
    store.lock_connection().unwrap().execute_batch("INSERT INTO memory_ingest_outbox(id,harness_id,native_session_id,event_kind,payload_json,enqueued_at) VALUES('outbox:event-1','codex','native-1','user_message','{}',1);").unwrap();
    store
        .purge_archived_thread("user-1", "thread-1", false)
        .unwrap();
    assert_eq!(
        store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM memory_ingest_outbox WHERE id='outbox:event-1'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        1
    );
}
