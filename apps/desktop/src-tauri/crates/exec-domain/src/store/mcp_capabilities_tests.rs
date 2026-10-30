use super::*;
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn store() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
               VALUES('conv-1','thread-1','user-1','One','codex',1,1),('conv-2','thread-1','user-1','Two','codex',1,1);",
        )
        .unwrap();
    store
}

fn grant(orchestration: OrchestrationAccess, deadline_at_ms: i64) -> CapabilityGrant {
    CapabilityGrant {
        run_id: None,
        orchestration,
        deadline_at_ms,
    }
}

fn issue_with(store: &Store, conversation: &str, orchestration: OrchestrationAccess) -> String {
    store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            conversation,
            &grant(orchestration, NOW + 3_600_000),
            NOW,
        )
        .unwrap()
}

fn issue(store: &Store, conversation: &str) -> String {
    issue_with(store, conversation, OrchestrationAccess::None)
}

#[test]
fn a_secret_proves_exactly_its_conversation() {
    let store = store();
    let secret = issue(&store, "conv-1");
    let scope = store
        .verify_conversation_capability(&secret, NOW + 1)
        .unwrap()
        .unwrap();
    assert_eq!(
        (
            scope.user_id.as_str(),
            scope.conversation_id.as_str(),
            scope.thread_id.as_str()
        ),
        ("user-1", "conv-1", "thread-1")
    );
    assert!(store.conversation_capability_valid(&scope, NOW + 2));
    let other = issue(&store, "conv-2");
    assert_ne!(secret, other);
    assert_eq!(
        store
            .verify_conversation_capability(&other, NOW)
            .unwrap()
            .unwrap()
            .conversation_id,
        "conv-2"
    );
}

#[test]
fn the_secret_is_never_stored_only_its_digest() {
    let store = store();
    let secret = issue(&store, "conv-1");
    assert_eq!(secret.len(), 43, "32 bytes, base64url without padding");
    let stored: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT token_sha256 FROM mcp_conversation_capabilities",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored.len(), 64);
    assert!(!stored.contains(&secret) && stored != secret);
}

#[test]
fn unknown_expired_and_revoked_tokens_prove_nothing() {
    let store = store();
    let secret = issue(&store, "conv-1");
    assert!(store
        .verify_conversation_capability("not-a-token", NOW)
        .unwrap()
        .is_none());
    assert!(store
        .verify_conversation_capability(&secret, NOW + 3_600_000 + CAPABILITY_GRACE_MS + 1)
        .unwrap()
        .is_none());
    let scope = store
        .verify_conversation_capability(&secret, NOW)
        .unwrap()
        .unwrap();
    store
        .revoke_conversation_capability("conv-1", NOW + 5)
        .unwrap();
    assert!(store
        .verify_conversation_capability(&secret, NOW + 6)
        .unwrap()
        .is_none());
    assert!(
        !store.conversation_capability_valid(&scope, NOW + 6),
        "rechecked on every call"
    );
    store
        .revoke_conversation_capability("conv-1", NOW + 9)
        .unwrap();
}

#[test]
fn a_replayed_issue_replaces_the_secret_and_clears_a_revocation() {
    let store = store();
    let first = issue(&store, "conv-1");
    store
        .revoke_conversation_capability("conv-1", NOW + 1)
        .unwrap();
    let second = issue(&store, "conv-1");
    assert!(
        store
            .verify_conversation_capability(&first, NOW + 2)
            .unwrap()
            .is_none(),
        "the old secret is gone"
    );
    assert!(store
        .verify_conversation_capability(&second, NOW + 2)
        .unwrap()
        .is_some());
}

#[test]
fn the_expiry_is_the_deadline_plus_grace_and_never_more_than_twelve_hours() {
    let store = store();
    let far = store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conv-1",
            &grant(OrchestrationAccess::None, NOW + 30 * 3_600_000),
            NOW,
        )
        .unwrap();
    let expiry: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT expires_at_ms FROM mcp_conversation_capabilities",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(expiry, NOW + 12 * 3_600_000);
    assert!(store
        .verify_conversation_capability(&far, NOW)
        .unwrap()
        .is_some());
    issue(&store, "conv-2");
    let near: i64 = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT expires_at_ms FROM mcp_conversation_capabilities WHERE conversation_id='conv-2'", [], |row| row.get(0))
        .unwrap();
    assert_eq!(near, NOW + 3_600_000 + CAPABILITY_GRACE_MS);
}

#[test]
fn deleting_the_conversation_removes_its_capability() {
    let store = store();
    let secret = issue(&store, "conv-1");
    store
        .lock_connection()
        .unwrap()
        .execute("DELETE FROM conversations WHERE id='conv-1'", [])
        .unwrap();
    assert!(store
        .verify_conversation_capability(&secret, NOW)
        .unwrap()
        .is_none());
}

fn verified(store: &Store, secret: &str, at_ms: i64) -> Option<ConversationScope> {
    store.verify_conversation_capability(secret, at_ms).unwrap()
}

#[test]
fn capability_access_is_stored_and_verified() {
    let store = store();
    for (conversation, access) in [
        ("conv-1", OrchestrationAccess::Member),
        ("conv-2", OrchestrationAccess::Delegate),
    ] {
        let secret = issue_with(&store, conversation, access);
        let scope = verified(&store, &secret, NOW + 1).unwrap();
        assert_eq!(scope.orchestration, access);
        assert!(store.conversation_capability_valid(&scope, NOW + 1));
    }
    let none = issue(&store, "conv-1");
    assert_eq!(
        verified(&store, &none, NOW + 1).unwrap().orchestration,
        OrchestrationAccess::None,
        "a replayed issue replaces the access along with the secret"
    );
}

#[test]
fn a_finished_worker_keeps_readback_only_until_its_deadline() {
    let store = store();
    let secret = issue_with(&store, "conv-1", OrchestrationAccess::Delegate);
    let before = verified(&store, &secret, NOW + 1).unwrap();

    assert!(store
        .downgrade_conversation_capability_to_readback("conv-1", NOW + 600_000)
        .unwrap());

    assert!(
        !store.conversation_capability_valid(&before, NOW + 2),
        "a session that saw delegate loses its tools the moment the worker finishes"
    );
    let after = verified(&store, &secret, NOW + 2).unwrap();
    assert_eq!(after.orchestration, OrchestrationAccess::Readback);
    assert!(store.conversation_capability_valid(&after, NOW + 3));
    assert!(verified(&store, &secret, NOW + 599_999).is_some());
    assert!(
        verified(&store, &secret, NOW + 600_000).is_none(),
        "readback ends at its own deadline, long before the capability expires"
    );
    assert!(!store.conversation_capability_valid(&after, NOW + 600_000));
}

#[test]
fn only_a_live_member_or_delegate_capability_moves_to_readback() {
    let store = store();
    let none = issue(&store, "conv-1");
    assert!(!store
        .downgrade_conversation_capability_to_readback("conv-1", NOW + 9)
        .unwrap());
    assert_eq!(
        verified(&store, &none, NOW + 1).unwrap().orchestration,
        OrchestrationAccess::None
    );

    issue_with(&store, "conv-2", OrchestrationAccess::Member);
    assert!(store
        .downgrade_conversation_capability_to_readback("conv-2", NOW + 9)
        .unwrap());
    assert!(
        !store
            .downgrade_conversation_capability_to_readback("conv-2", NOW + 99)
            .unwrap(),
        "a repeat must not extend the deadline"
    );
    store
        .revoke_conversation_capability("conv-2", NOW + 1)
        .unwrap();
    assert!(!store
        .downgrade_conversation_capability_to_readback("conv-2", NOW + 9)
        .unwrap());
}

#[test]
fn a_replayed_issue_ends_a_readback() {
    let store = store();
    issue_with(&store, "conv-1", OrchestrationAccess::Delegate);
    store
        .downgrade_conversation_capability_to_readback("conv-1", NOW + 600_000)
        .unwrap();

    let secret = issue_with(&store, "conv-1", OrchestrationAccess::Delegate);

    let scope = verified(&store, &secret, NOW + 1).unwrap();
    assert_eq!(scope.orchestration, OrchestrationAccess::Delegate);
    let deadline: Option<i64> = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT readback_until_ms FROM mcp_conversation_capabilities",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(deadline, None);
}
