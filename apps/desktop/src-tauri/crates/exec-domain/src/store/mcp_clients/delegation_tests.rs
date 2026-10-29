use super::tests::{fixture, open, registration};
use crate::orchestration::{
    delegate_item::DelegateItem,
    service::{DelegateRequest, OrchestrationService},
    types::SwarmIsolation,
};
use std::sync::Arc;

fn item(name: &str, role: &str) -> DelegateItem {
    DelegateItem {
        name: Some(name.into()),
        role: Some(role.into()),
        spec: None,
        task: format!("Investigate {name}"),
        title: None,
        agent: Some("codex".into()),
        isolation: SwarmIsolation::Shared,
        base_commit_sha: None,
        depends_on: vec![],
        key: None,
    }
}
#[test]
fn external_queue_drains_without_fake_conversations_and_rechecks_revocation() {
    let (store, _dir, path) = fixture();
    let store = Arc::new(store);
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let (ports, _) = crate::orchestration::service_fixture::ports(&store);
    let service = OrchestrationService::new(store.clone(), ports);
    let now = chrono::Utc::now().timestamp_millis();
    let reply = service
        .delegate(
            &session.actor_id,
            &DelegateRequest {
                items: vec![item("first", "reviewer"), item("second", "reviewer")],
                window: Some(1),
            },
            now,
        )
        .unwrap();
    assert_eq!(reply.totals.running, 1);
    assert_eq!(reply.totals.queued, 1);
    let queued = store.queue_due(8).unwrap();
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].parent_conversation_id, None);
    assert_eq!(queued[0].parent_run_id, session.run_id);
    let first = reply.receipts.iter().find(|r| r.name == "first").unwrap();
    store
        .settle_worker_attempt(&first.worker_id, 1, "succeeded", None, now + 1)
        .unwrap();
    service
        .dispatch(session.run_id.as_ref().unwrap(), now + 2)
        .unwrap();
    assert!(store.queue_due(8).unwrap().is_empty());
    let next = service
        .delegate(
            &session.actor_id,
            &DelegateRequest {
                items: vec![item("third", "reviewer")],
                window: Some(1),
            },
            now + 3,
        )
        .unwrap();
    assert_eq!(next.totals.queued, 1);
    store
        .mcp_client_revoke("user-1", "org-1", &session.connection_id, now + 4)
        .unwrap();
    assert!(
        store.queue_due(8).unwrap().is_empty(),
        "revocation cancels outstanding queue ownership"
    );
    service
        .dispatch(session.run_id.as_ref().unwrap(), now + 5)
        .unwrap();
}
#[test]
fn external_read_only_root_cannot_delegate_a_writer() {
    let (store, _dir, path) = fixture();
    let store = Arc::new(store);
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let (ports, _) = crate::orchestration::service_fixture::ports(&store);
    let service = OrchestrationService::new(store, ports);
    assert!(service
        .delegate(
            &session.actor_id,
            &DelegateRequest {
                items: vec![item("writer", "implementer")],
                window: None
            },
            chrono::Utc::now().timestamp_millis()
        )
        .is_err());
}
