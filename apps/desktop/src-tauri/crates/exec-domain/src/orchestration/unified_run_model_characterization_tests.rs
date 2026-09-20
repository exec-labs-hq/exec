use crate::store::orchestration::{DelegationReceiptRequest, DelegationReceiptState};
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn store_with_parent_conversation() -> Store {
    let store = Store::open_in_memory().expect("in-memory store opens");
    let connection = store
        .lock_connection()
        .expect("store connection is available");
    connection
        .execute_batch(
            "INSERT INTO users(id, email, updated_at, last_seen_at)
               VALUES('user-1', 'person@example.com', 1, 1);
             INSERT INTO repositories(id, user_id, name, origin, path, base_branch,
                                      created_at, updated_at)
               VALUES('repo-1', 'user-1', 'Exec', 'local', '/tmp/exec', 'main', 1, 1);
             INSERT INTO threads(id, repository_id, user_id, title, last_active,
                                 created_at, updated_at, branch, worktree_path)
               VALUES('thread-1', 'repo-1', 'user-1', 'Characterization', 1, 1, 1,
                      'feature/characterization', '/tmp/exec-characterization');
             INSERT INTO conversations(id, thread_id, user_id, title, harness_id,
                                       title_source, created_at, updated_at)
               VALUES('parent-1', 'thread-1', 'user-1', 'Characterization', 'codex',
                      'generated', 1, 1);",
        )
        .expect("parent conversation fixture inserts");
    drop(connection);
    store
}

#[test]
fn refused_delegation_remains_a_parent_visible_status_without_a_worker() {
    let store = store_with_parent_conversation();
    let receipt = store
        .create_delegation_receipt(&DelegationReceiptRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "parent-1",
            role_id: "builtin_implementer",
            task: "Assess the unavailable agent.",
            idempotency_key: Some("characterization-refusal"),
            now_ms: NOW,
        })
        .expect("delegation receipt is recorded")
        .receipt;
    assert_eq!(receipt.state, DelegationReceiptState::Pending);

    assert!(store
        .refuse_delegation_receipt(
            &receipt.id,
            "agent_disabled",
            "Enable a coding agent before delegating.",
            NOW + 1,
        )
        .expect("delegation refusal is retained"));

    let run = store
        .thread_orchestration("user-1", "thread-1", NOW + 1)
        .expect("delegation status is readable")
        .expect("refused delegation remains visible");
    assert!(run.workers.is_empty(), "a refusal must not create a worker");
    assert_eq!(run.receipts.len(), 1);
    assert_eq!(run.receipts[0].state, DelegationReceiptState::Refused);
    assert_eq!(
        run.receipts[0].failure_code.as_deref(),
        Some("agent_disabled")
    );
}
