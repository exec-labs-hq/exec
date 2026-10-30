//! The send-generated Exec turn identity must survive live delivery to the Host.
#[path = "delivery_host_fixture.rs"]
mod fixture;
#[path = "delivery_interrupt_host_tests.rs"]
mod interrupt;

use exec_domain::harness_host::runtime::{HarnessHostRuntime, RuntimeState};
use exec_domain::tasks::TaskService;
use fixture::Host;
use std::sync::Arc;

use super::super::delivery_pump;
use super::super::executor_harness::HarnessManagedExecutor;
use super::super::executor_managed::ManagedExecutor;
use super::super::executor_select::SwarmExecutors;
use super::super::tests::{setup, NOW};
use super::{cid_of, row, send_dir, spawn_one};

#[test]
fn send_generated_turn_uuid_reaches_host_injection() {
    let h = setup();
    spawn_one(&h, "child", "codex");
    let cid = cid_of(&h);
    let host = Host::new();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let harness = Arc::new(HarnessHostRuntime::new(
        h.store.clone(),
        host.home.path().join("data"),
        None,
        "test".into(),
    ));
    *harness.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge: host.bridge.clone(),
    };
    let managed = HarnessManagedExecutor::new(
        h.store.clone(),
        harness,
        Arc::new(TaskService::new(host.home.path().join("tasks")).unwrap()),
        runtime.handle().clone(),
    );
    // Production deliver_prompt calls send_conversation_text, which allocates the turn UUID.
    managed
        .deliver_prompt(&cid, "Inspect the authentication flow", NOW + 2)
        .unwrap();
    let sends = host.requests("sends.jsonl");
    assert_eq!(sends.len(), 1);
    let sent_turn = sends[0]["execTurnId"].as_str().unwrap();
    assert_eq!(
        uuid::Uuid::parse_str(sent_turn).unwrap().get_version_num(),
        4
    );
    assert_eq!(
        h.store.latest_open_turn_id(&cid).unwrap().as_deref(),
        Some(sent_turn)
    );
    // Exec wrote this prompt, not the person, so the ledger must not claim they did.
    let (origin, rights): (String, String) = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT content_origin, rights_basis FROM conversation_items
             WHERE conversation_id = ?1 AND kind = 'user_message'",
            [&cid],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        (origin.as_str(), rights.as_str()),
        ("system_generated", "exec_generated")
    );
    let mid = send_dir(&h, "child", "Focus on token expiry", "host-turn", NOW + 3);
    let executors = SwarmExecutors::new(managed, h.terminal.clone());
    let delivered = delivery_pump::pass(&h.store, &executors, NOW + 4).unwrap();
    let injects = host.requests("injects.jsonl");
    assert_eq!(injects.len(), 1);
    assert_eq!(injects[0]["sessionId"], cid);
    assert!(injects[0]["text"]
        .as_str()
        .unwrap()
        .contains("Focus on token expiry"));
    assert_eq!(
        injects[0]["expectedTurnId"], sent_turn,
        "the Host fence must use send_conversation_text's UUID, not worker generation"
    );
    assert_eq!(delivered, 1);
    let delivery = row(&h, &mid);
    assert_eq!(delivery.lane.as_deref(), Some("steer"));
    assert_eq!(delivery.delivered_at_ms, Some(NOW + 4));
    assert_eq!(host.bridge.counters().frames_rejected, 0);
    assert_eq!(host.bridge.counters().responses_unmatched, 0);
}
