//! Personal Task roots get Exec tools, but never the person's connected sources.

use super::*;
use crate::harness_host::runtime::resume_capability::issue_resume_capability;
use crate::harness_host::runtime::{
    user_mcp_admission, HarnessRuntimeCapabilities, HarnessSecrets,
};
use crate::store::orchestration::message_fixture::NOW;
use std::sync::atomic::{AtomicUsize, Ordering};

fn task(purpose: Option<&str>) -> Arc<Store> {
    let store = Arc::new(Store::open_in_memory().unwrap());
    let db = store.lock_connection().unwrap();
    db.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at)
           VALUES('user-1','person@example.com',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
           VALUES('task-1',NULL,'user-1','Task',1,1,1,'','/tmp/personal-task','task');",
    )
    .unwrap();
    db.execute(
        "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at,purpose)
           VALUES('chat-1','task-1','user-1','Task','codex','generated',1,1,?1)",
        [purpose],
    )
    .unwrap();
    drop(db);
    store
}

async fn create_grant(
    store: Arc<Store>,
    harness: &str,
    planning: bool,
) -> Result<(Option<String>, bool), ServiceError> {
    prepare_conversation_capability(
        store,
        "user-1".into(),
        "task-1".into(),
        "chat-1".into(),
        harness.into(),
        "Personal work".into(),
        false,
        planning,
        None,
    )
    .await
}

#[tokio::test]
async fn personal_root_gets_creation_grant_even_with_swarm_off_and_keeps_normal_file_policy() {
    let store = task(Some("personal"));
    let (token, allocated) = create_grant(store.clone(), "codex", false).await.unwrap();
    let token = token.expect("personal Task root needs its interactive Exec capability");
    assert!(allocated);
    let scope = store
        .verify_conversation_capability(&token, chrono::Utc::now().timestamp_millis())
        .unwrap()
        .unwrap();
    assert_eq!(scope.orchestration, OrchestrationAccess::Delegate);
    assert_eq!(scope.conversation_id, "chat-1");
    let (repository, budget, swarm): (Option<String>, i64, i64) = {
        let db = store.lock_connection().unwrap();
        db.query_row(
            "SELECT r.repository_id,r.item_budget,c.swarm_enabled FROM runs AS r
               JOIN conversations AS c ON c.id=r.parent_conversation_id WHERE c.id='chat-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap()
    };
    assert_eq!((repository, budget, swarm), (None, 1000, 0));
    assert_eq!(
        resolve_conversation_file_policy(store, "chat-1".into())
            .await
            .unwrap(),
        None
    );
}

#[test]
fn personal_root_resume_after_25_hours_gets_fresh_delegate_grant_same_run() {
    let store = task(Some("personal"));
    let first = issue_resume_capability(&store, "user-1", "task-1", "chat-1", NOW)
        .unwrap()
        .expect("personal Task root needs a grant after reattach");
    let original = store
        .verify_conversation_capability(&first, NOW)
        .unwrap()
        .unwrap();
    let later = NOW + 25 * 3_600_000;
    assert!(store
        .verify_conversation_capability(&first, later)
        .unwrap()
        .is_none());
    let second = issue_resume_capability(&store, "user-1", "task-1", "chat-1", later)
        .unwrap()
        .unwrap();
    assert!(store
        .verify_conversation_capability(&first, later)
        .unwrap()
        .is_none());
    let scope = store
        .verify_conversation_capability(&second, later)
        .unwrap()
        .unwrap();
    assert_eq!(scope.orchestration, OrchestrationAccess::Delegate);
    assert_eq!(scope.run_id, original.run_id);
    assert_ne!(scope.capability_id, original.capability_id);
    assert!(store.conversation_capability_valid(&scope, later));
    let leases: i64 = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM worktree_write_leases", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(leases, 0);
}

#[tokio::test]
async fn legacy_task_and_unsupported_or_planning_personal_roots_get_no_grant() {
    let legacy = task(None);
    assert_eq!(
        create_grant(legacy.clone(), "codex", false).await.unwrap(),
        (None, false)
    );
    assert_eq!(
        issue_resume_capability(&legacy, "user-1", "task-1", "chat-1", NOW).unwrap(),
        None
    );
    let personal = task(Some("personal"));
    let root = tempfile::tempdir().unwrap();
    let runtime = HarnessHostRuntime::new(
        personal.clone(),
        root.path().join("artifacts"),
        None,
        "test".into(),
    );
    for (harness, planning) in [("unknown_vendor", false), ("codex", true)] {
        assert_eq!(
            create_grant(personal.clone(), harness, planning)
                .await
                .unwrap(),
            (None, false)
        );
        assert_eq!(
            prepare_resume_capability(&runtime, "user-1", "task-1", "chat-1", harness, planning,)
                .await
                .unwrap(),
            None
        );
    }
    let count: i64 = personal
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM runs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn antigravity_personal_root_gets_creation_and_resume_grants() {
    let personal = task(Some("personal"));
    let (token, allocated) = create_grant(personal.clone(), "antigravity_cli", false)
        .await
        .unwrap();
    assert!(allocated);
    assert!(token.is_some());
    let root = tempfile::tempdir().unwrap();
    let runtime =
        HarnessHostRuntime::new(personal, root.path().join("artifacts"), None, "test".into());
    assert!(prepare_resume_capability(
        &runtime,
        "user-1",
        "task-1",
        "chat-1",
        "antigravity_cli",
        false
    )
    .await
    .unwrap()
    .is_some());
}

#[tokio::test]
async fn personal_purpose_cannot_grant_another_users_or_deleted_chat() {
    let store = task(Some("personal"));
    assert_eq!(
        issue_resume_capability(&store, "other", "task-1", "chat-1", NOW).unwrap(),
        None
    );
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE conversations SET deleted_at=1", [])
        .unwrap();
    assert_eq!(
        create_grant(store.clone(), "codex", false).await.unwrap(),
        (None, false)
    );
    assert_eq!(
        issue_resume_capability(&store, "user-1", "task-1", "chat-1", NOW).unwrap(),
        None
    );
}

#[derive(Default)]
struct CountingSecrets(AtomicUsize);
impl HarnessSecrets for CountingSecrets {
    fn harness_api_key(&self, _: &str, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set_harness_api_key(&self, _: &str, _: &str, _: Option<&str>) -> Result<(), ServiceError> {
        Ok(())
    }
    fn user_mcp_config(&self, _: &str) -> Result<Option<String>, ServiceError> {
        self.0.fetch_add(1, Ordering::SeqCst);
        Ok(None)
    }
}

#[tokio::test]
async fn personal_root_never_reads_connected_source_secrets_even_with_owner_marker() {
    let store = task(Some("personal"));
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO user_mcp_conversations(conversation_id,user_id) VALUES('chat-1','user-1')",
            [],
        )
        .unwrap();
    let secrets = Arc::new(CountingSecrets::default());
    let mut capabilities = HarnessRuntimeCapabilities::detached();
    capabilities.secrets = secrets.clone();
    let root = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::with_capabilities(
        store,
        root.path().join("artifacts"),
        None,
        "test".into(),
        capabilities,
    ));
    assert_eq!(
        user_mcp_admission::configuration(
            &runtime,
            "user-1",
            "chat-1",
            "codex",
            &None,
            false,
            Some(UserMcpCaller::new(|| true)),
        )
        .await
        .unwrap(),
        None
    );
    assert_eq!(secrets.0.load(Ordering::SeqCst), 0);
}
