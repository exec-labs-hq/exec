use super::tests::{fixture, open, registration};
use crate::{orchestration::types::OrchestrationAccess, store::mcp_capabilities::CapabilityGrant};

#[test]
fn external_child_capability_rechecks_canonical_checkout_ownership() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    let token = store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conversation-1",
            &CapabilityGrant {
                run_id: session.run_id,
                orchestration: OrchestrationAccess::Member,
                deadline_at_ms: session.expires_at_ms,
            },
            now,
        )
        .unwrap();
    let scope = store
        .verify_conversation_capability(&token, now)
        .unwrap()
        .unwrap();
    let replacement = tempfile::tempdir().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path=?1 WHERE id='thread-1'",
            [replacement.path().to_str().unwrap()],
        )
        .unwrap();
    assert!(!store.conversation_capability_valid(&scope, now + 1));
    assert!(store
        .verify_conversation_capability(&token, now + 1)
        .unwrap()
        .is_none());
}
