//! The history refresh and "Load earlier" read an archived Task through the same
//! snapshot command as an open one, so it must admit archived history read-only.

use super::operations::transcript::harness_conversation_snapshot;
use super::*;

fn runtime(archived: bool) -> Arc<HarnessHostRuntime> {
    let store = Arc::new(Store::open_in_memory().unwrap());
    let archived_at = if archived { "90" } else { "NULL" };
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','a@example.test',1,1),('user-2','b@example.test',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,kind,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('chat-thread',NULL,'user-1','Chat','task',1,1,1,'','/tmp/chat-thread');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at,purpose,archived_at)
               VALUES('chat','chat-thread','user-1','Chat','codex','generated','idle',1,1,'personal',{archived_at});"
        ))
        .unwrap();
    for sequence in 1..=7 {
        store.lock_connection().unwrap().execute(
            "INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,text_content,created_at)
             VALUES(?1,'chat','user-1',?2,'user','user_message','human_provided',?3,1)",
            rusqlite::params![format!("message-{sequence}"), sequence, format!("Saved message {sequence}")],
        ).unwrap();
    }
    let root = std::env::temp_dir().join(format!("exec-snapshot-{}", uuid::Uuid::new_v4()));
    Arc::new(HarnessHostRuntime::new(store, root, None, "test".into()))
}

async fn read(
    runtime: &Arc<HarnessHostRuntime>,
    user: &str,
    before: Option<i64>,
) -> Result<HarnessConversationSnapshot, ServiceError> {
    harness_conversation_snapshot(
        runtime.clone(),
        user.into(),
        "chat".into(),
        None,
        before,
        Some(5),
    )
    .await
}

#[tokio::test]
async fn archived_task_history_reads_and_pages_read_only_for_its_owner() {
    let runtime = runtime(true);
    let snapshot = read(&runtime, "user-1", None).await.unwrap();
    assert!(snapshot.read_only);
    assert_eq!(snapshot.items.len(), 5);
    assert_eq!(
        snapshot.items[0].text_content.as_deref(),
        Some("Saved message 1")
    );
    let earlier = read(&runtime, "user-1", Some(5)).await.unwrap();
    assert!(earlier.read_only, "Load earlier");
    assert_eq!(
        earlier
            .items
            .iter()
            .map(|item| item.sequence)
            .collect::<Vec<_>>(),
        [1, 2, 3, 4]
    );
    assert!(read(&runtime, "user-2", None).await.is_err(), "owner only");
}

#[tokio::test]
async fn an_active_task_snapshot_stays_writable() {
    assert!(
        !read(&runtime(false), "user-1", None)
            .await
            .unwrap()
            .read_only
    );
}
