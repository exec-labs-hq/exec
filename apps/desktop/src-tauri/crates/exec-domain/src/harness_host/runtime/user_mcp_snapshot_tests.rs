//! Authority can change while the OS credential read is pending.
use super::*;
use crate::store::orchestration::message_fixture::swarm;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

struct SwitchingSecrets {
    live: Arc<AtomicBool>,
    reads: AtomicUsize,
    revoke_marker: Option<Arc<Store>>,
}
impl HarnessSecrets for SwitchingSecrets {
    fn harness_api_key(&self, _: &str, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set_harness_api_key(&self, _: &str, _: &str, _: Option<&str>) -> Result<(), ServiceError> {
        Ok(())
    }
    fn user_mcp_config(&self, _: &str) -> Result<Option<String>, ServiceError> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        if let Some(store) = &self.revoke_marker {
            store
                .lock_connection()
                .unwrap()
                .execute("DELETE FROM user_mcp_conversations", [])
                .unwrap();
        } else {
            self.live.store(false, Ordering::SeqCst);
        }
        Ok(Some(serde_json::json!({"revision":1,"servers":[{"id":"server-1","name":"docs","harness_id":"codex","enabled":true,"type":"stdio","command":"tool","args":[],"url":null,"env":{"TOKEN":"private-marker"},"headers":{}}]}).to_string()))
    }
}
#[tokio::test]
async fn user_mcp_snapshot_rechecks_authority_before_and_after_credential_read() {
    for (initially_live, revoke_marker) in [(false, false), (true, false), (true, true)] {
        let fixture = swarm();
        fixture
            .store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO user_mcp_conversations VALUES('conversation-1','user-1')",
                [],
            )
            .unwrap();
        let live = Arc::new(AtomicBool::new(initially_live));
        let secrets = Arc::new(SwitchingSecrets {
            live: live.clone(),
            reads: AtomicUsize::new(0),
            revoke_marker: revoke_marker.then(|| fixture.store.clone()),
        });
        let mut capabilities = HarnessRuntimeCapabilities::detached();
        capabilities.secrets = secrets.clone();
        let root = tempfile::tempdir().unwrap();
        let runtime = Arc::new(HarnessHostRuntime::with_capabilities(
            fixture.store,
            root.path().join("artifacts"),
            None,
            "test".into(),
            capabilities,
        ));
        let caller = UserMcpCaller::new(move || live.load(Ordering::SeqCst));
        let result = configuration(
            &runtime,
            "user-1",
            "conversation-1",
            "codex",
            &None,
            false,
            Some(caller),
        )
        .await;
        let error = result.expect_err("stale authority cannot release credentials");
        assert_eq!(error.code, "not_allowed");
        assert!(!error.message.contains("private-marker"));
        assert_eq!(
            secrets.reads.load(Ordering::SeqCst),
            usize::from(initially_live)
        );
    }
}

struct UnreadableSecrets;
impl HarnessSecrets for UnreadableSecrets {
    fn harness_api_key(&self, _: &str, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set_harness_api_key(&self, _: &str, _: &str, _: Option<&str>) -> Result<(), ServiceError> {
        Ok(())
    }
    fn user_mcp_config(&self, _: &str) -> Result<Option<String>, ServiceError> {
        Err(super::user_mcp::unavailable())
    }
}
#[tokio::test]
async fn an_unreadable_credential_store_starts_the_chat_without_saved_tools() {
    let fixture = swarm();
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO user_mcp_conversations VALUES('conversation-1','user-1')",
            [],
        )
        .unwrap();
    let mut capabilities = HarnessRuntimeCapabilities::detached();
    capabilities.secrets = Arc::new(UnreadableSecrets);
    let root = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::with_capabilities(
        fixture.store,
        root.path().join("artifacts"),
        None,
        "test".into(),
        capabilities,
    ));
    let config = configuration(
        &runtime,
        "user-1",
        "conversation-1",
        "codex",
        &None,
        false,
        Some(UserMcpCaller::new(|| true)),
    )
    .await;
    assert_eq!(config.unwrap(), None);
}

#[tokio::test]
async fn a_chat_whose_native_authority_lapses_during_creation_is_marked_failed() {
    let fixture = swarm();
    let store = fixture.store.clone();
    let root = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::with_capabilities(
        fixture.store,
        root.path().join("artifacts"),
        None,
        "test".into(),
        HarnessRuntimeCapabilities::detached(),
    ));
    // Native authority holds when the chat is recorded and lapses before its tools are read.
    let checks = Arc::new(AtomicUsize::new(0));
    let caller = UserMcpCaller::new(move || checks.fetch_add(1, Ordering::SeqCst) == 0);
    let tasks = Arc::new(crate::tasks::TaskService::new(root.path().join("work_scopes")).unwrap());
    let error = create_thread_conversation_with_id(
        runtime,
        tasks,
        "user-1".into(),
        "thread-1".into(),
        "codex".into(),
        None,
        "New chat".into(),
        "created-chat".into(),
        None,
        Some(caller),
    )
    .await
    .expect_err("a lapsed caller cannot start tool-bearing chats");
    assert_eq!(error.code, "not_allowed");
    let state: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state FROM conversations WHERE id='created-chat'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, "failed");
}
