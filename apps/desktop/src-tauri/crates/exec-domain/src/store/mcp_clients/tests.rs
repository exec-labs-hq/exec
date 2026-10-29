use crate::store::Store;
#[test]
fn external_registration_schema_is_present() {
    let store = Store::open_in_memory().unwrap();
    let connection = store.lock_connection().unwrap();
    let count: i64 = connection.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('mcp_clients','mcp_external_sessions')",
        [], |row| row.get(0)).unwrap();
    assert_eq!(count, 2);
}

use super::{ExternalPolicy, NewMcpClient, OpenExternalSession};

fn policy() -> ExternalPolicy {
    ExternalPolicy {
        toolsets: vec!["browser".into(), "swarm".into()],
        allow_write: false,
        allow_external: false,
        personal_memory: false,
    }
}
pub(super) fn registration(path: &str) -> NewMcpClient {
    NewMcpClient {
        connection_id: "connection-test".into(),
        credential_hash: "a".repeat(64),
        user_id: "user-1".into(),
        organization_id: "org-1".into(),
        account_epoch: 1,
        label: "Cursor".into(),
        client_kind: "cursor".into(),
        project_id: "repository-1".into(),
        thread_id: "thread-1".into(),
        workspace_path: path.into(),
        policy: policy(),
        expires_at_ms: chrono::Utc::now().timestamp_millis() + 100_000,
        now_ms: chrono::Utc::now().timestamp_millis(),
    }
}
pub(super) fn open(path: &str) -> OpenExternalSession {
    OpenExternalSession {
        connection_id: "connection-test".into(),
        credential_hash: "a".repeat(64),
        user_id: "user-1".into(),
        organization_id: "org-1".into(),
        account_epoch: 1,
        workspace_path: path.into(),
        requested_policy: policy(),
        now_ms: chrono::Utc::now().timestamp_millis(),
    }
}
pub(super) fn fixture() -> (Store, tempfile::TempDir, String) {
    let dir = tempfile::tempdir().unwrap();
    let path = std::fs::canonicalize(dir.path())
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    let store = crate::store::test_support::store_with_conversation();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path=?1 WHERE id='thread-1'",
            [&path],
        )
        .unwrap();
    (store, dir, path)
}
#[test]
fn external_root_has_no_chat_or_harness_and_actor_is_ledger_bound() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let run = store
        .ensure_external_control_run(
            &session.session_id,
            "Work",
            chrono::Utc::now().timestamp_millis(),
        )
        .unwrap();
    assert_eq!(session.run_id.as_deref(), Some(run.run_id.as_str()));
    let guard = store.lock_connection().unwrap();
    let (chat,harness):(Option<String>,Option<String>)=guard.query_row("SELECT r.parent_conversation_id,a.harness_id FROM runs r
        JOIN orchestration_workers w ON w.run_id=r.id JOIN orchestration_worker_attempts a ON a.worker_id=w.id WHERE r.id=?1",[&run.run_id],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!((chat, harness), (None, None));
    let actor = crate::store::orchestration::external_actor_for_test(&guard, &session.actor_id)
        .unwrap()
        .unwrap();
    assert_eq!(actor.worker_id, run.worker_id);
    assert!(
        crate::store::orchestration::external_actor_for_test(&guard, "external:invented")
            .unwrap()
            .is_none()
    );
    drop(guard);
    let view = store
        .active_orchestrations("user-1", chrono::Utc::now().timestamp_millis())
        .unwrap();
    assert_eq!(view[0].parent_conversation_id, None);
    assert_eq!(view[0].workers[0].harness_id, None);
    assert_eq!(
        view[0].workers[0].interface_mode,
        crate::store::orchestration::InterfaceMode::External
    );
}
#[test]
fn external_proof_account_checkout_and_policy_never_widen() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let mut bad = open(&path);
    bad.credential_hash = "b".repeat(64);
    assert!(store.open_external_session(bad).is_err());
    let mut bad = open(&path);
    bad.organization_id = "other".into();
    assert!(store.open_external_session(bad).is_err());
    let mut bad = open(&path);
    bad.account_epoch = 2;
    assert!(store.open_external_session(bad).is_err());
    let other = tempfile::tempdir().unwrap();
    let mut bad = open(other.path().to_str().unwrap());
    bad.requested_policy.allow_write = true;
    assert!(store.open_external_session(bad).is_err());
    let mut request = open(&path);
    request.requested_policy.allow_write = true;
    request.requested_policy.allow_external = true;
    request.requested_policy.personal_memory = true;
    let session = store.open_external_session(request).unwrap();
    assert!(
        !session.policy.allow_write
            && !session.policy.allow_external
            && !session.policy.personal_memory
    );
    let mut bad = open(&path);
    bad.requested_policy.toolsets.push("memory".into());
    assert!(store.open_external_session(bad).is_err());
}
#[test]
fn external_revocation_closes_actor_and_session_and_fences_revision() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    assert_eq!(
        store
            .mcp_client_revoke("user-1", "org-1", "connection-test", now)
            .unwrap()
            .len(),
        1
    );
    assert!(store
        .validate_external_session(&session.session_id, "user-1", "org-1", 1, 1, now)
        .unwrap()
        .is_none());
    store.settle_closed_external_runs(now).unwrap();
    store.mcp_client_reapprove(registration(&path)).unwrap();
    let next = store.open_external_session(open(&path)).unwrap();
    assert!(next.grant_revision > session.grant_revision);
    assert_ne!(next.session_id, session.session_id);
    let guard = store.lock_connection().unwrap();
    assert!(
        crate::store::orchestration::external_actor_for_test(&guard, &session.actor_id)
            .unwrap()
            .is_none()
    );
}
#[test]
fn external_capacity_and_startup_lifetime_are_bounded() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    for _ in 0..8 {
        store.open_external_session(open(&path)).unwrap();
    }
    assert!(store.open_external_session(open(&path)).is_err());
    assert_eq!(
        store
            .close_all_external_sessions(chrono::Utc::now().timestamp_millis())
            .unwrap(),
        8
    );
    assert!(store.open_external_session(open(&path)).is_ok());
}

#[test]
fn external_checkout_replacement_and_duplicate_aliases_fail_closed() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let replacement = tempfile::tempdir().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path=?1 WHERE id='thread-1'",
            [replacement.path().to_str().unwrap()],
        )
        .unwrap();
    assert!(store
        .validate_external_session(
            &session.session_id,
            "user-1",
            "org-1",
            1,
            1,
            chrono::Utc::now().timestamp_millis()
        )
        .unwrap()
        .is_none());
    assert!(store.open_external_session(open(&path)).is_err());
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path=?1 WHERE id='thread-1'",
            [&path],
        )
        .unwrap();
    store.lock_connection().unwrap().execute("INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
        VALUES('thread-2','repository-1','user-1','Duplicate',1,1,1,'main',?1)",[&path]).unwrap();
    assert!(store.open_external_session(open(&path)).is_err());
    assert!(store.mcp_client_reapprove(registration(&path)).is_err());
}
#[test]
fn external_child_capability_retains_ceiling_and_revocation() {
    use crate::{
        orchestration::types::OrchestrationAccess, store::mcp_capabilities::CapabilityGrant,
    };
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
                run_id: session.run_id.clone(),
                orchestration: OrchestrationAccess::Member,
                deadline_at_ms: session.expires_at_ms + 1000,
            },
            now,
        )
        .unwrap();
    let scope = store
        .verify_conversation_capability(&token, now)
        .unwrap()
        .unwrap();
    assert_eq!(
        store
            .conversation_external_session(&scope, now)
            .unwrap()
            .unwrap()
            .policy,
        session.policy
    );
    assert!(store.conversation_capability_valid(&scope, now));
    store
        .close_external_session(&session.session_id, now + 1)
        .unwrap();
    assert!(!store.conversation_capability_valid(&scope, now + 2));
    assert!(store
        .conversation_external_session(&scope, now + 2)
        .is_err());
    assert!(store
        .verify_conversation_capability(&token, now + 2)
        .unwrap()
        .is_none());
}
#[test]
fn external_expiry_sweeps_root_and_run_without_reconnect() {
    let (store, _dir, path) = fixture();
    let now = chrono::Utc::now().timestamp_millis();
    let mut registration = registration(&path);
    registration.expires_at_ms = now + 100_000_000;
    store.mcp_client_create(registration).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    assert!(session.expires_at_ms <= chrono::Utc::now().timestamp_millis() + 43_200_000);
    assert_eq!(
        store
            .settle_closed_external_runs(session.expires_at_ms + 1)
            .unwrap(),
        1
    );
    let (phase, deadline): (String, i64) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT phase,deadline_at_ms FROM runs WHERE id=?1",
            [session.run_id.as_ref().unwrap()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(phase, "settled");
    assert_eq!(deadline, session.expires_at_ms);
}
