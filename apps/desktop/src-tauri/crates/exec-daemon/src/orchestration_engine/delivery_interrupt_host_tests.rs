//! An interrupt changes the turn while keeping the worker's scoped attachment.
use super::*;
use crate::orchestration_engine::tests::{item, pinned};
use crate::orchestration_engine::OrchestrationEngine;
use exec_domain::orchestration::message::MessageKind;
use exec_domain::orchestration::service::DelegateRequest;
use serde_json::json;

#[test]
fn nested_managed_interrupt_keeps_scope_and_waits_for_turn_settlement() {
    let h = setup();
    let mut lead = item("lead", "Lead the research");
    lead.role = None;
    lead.spec = Some(json!({
        "instructions": "Delegate one reader", "agent": "codex",
        "mutation": "read_only", "canDelegate": true
    }));
    h.service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![lead],
                window: Some(1),
            },
            NOW,
        )
        .unwrap();
    h.engine.tick(NOW + 1).unwrap();
    let parent = h.managed.created.lock().unwrap()[0].conversation_id.clone();
    let receipt = h
        .service
        .delegate(
            &parent,
            &DelegateRequest {
                items: vec![pinned("leaf", "Inspect the code")],
                window: Some(1),
            },
            NOW + 2,
        )
        .unwrap();
    let worker = receipt.receipts[0].worker_id.clone();
    h.store
        .set_harness_enabled("user-1", "codex", true, NOW)
        .unwrap();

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
    let executors = SwarmExecutors::new(managed, h.terminal.clone());
    let engine =
        OrchestrationEngine::new(h.store.clone(), h.service.clone(), executors.clone(), None);
    assert_eq!(engine.launch_pass(NOW + 3).unwrap(), 1);
    assert_eq!(engine.bind_pass(NOW + 4).unwrap(), 1);
    let requests = host.requests("requests.jsonl");
    let create = requests
        .iter()
        .find(|p| p["op"] == "session.create")
        .unwrap();
    let cid = create["sessionId"].as_str().unwrap();
    let token = create["mcpToken"].as_str().unwrap();
    let scope = h
        .store
        .verify_conversation_capability(token, NOW + 4)
        .unwrap()
        .unwrap();
    assert_eq!(scope.conversation_id, cid);
    assert_eq!(
        h.store.orchestration_peek(cid).unwrap().unwrap().worker_id,
        worker
    );
    let path: String = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT path FROM orchestration_workers WHERE id=?1",
            [&worker],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(path, "/root/lead/leaf");
    let turn = h.store.latest_open_turn_id(cid).unwrap().unwrap();
    let outgoing = super::super::msg(
        "leaf",
        MessageKind::Directive,
        "Pivot now",
        "interrupt-leaf",
        true,
    );
    let mid = super::super::send_raw(&h, &parent, &outgoing, NOW + 5);

    let delivered = delivery_pump::pass(&h.store, &executors, NOW + 6).unwrap();
    let requests = host.requests("requests.jsonl");
    let operations: Vec<_> = requests.iter().map(|p| p["op"].as_str().unwrap()).collect();
    assert!(
        !requests
            .iter()
            .any(|p| p["op"] == "session.close" || p["op"] == "session.resume"),
        "interrupt acknowledgement must not close the scoped native attachment: {operations:?}"
    );
    assert_eq!(delivered, 0);
    assert_eq!(host.requests("sends.jsonl").len(), 1);
    assert_eq!(
        h.store.latest_open_turn_id(cid).unwrap().as_deref(),
        Some(turn.as_str())
    );
    assert_eq!(row(&h, &mid).delivered_at_ms, None);

    // Simulate the observer committing the native turn's interrupted terminal event.
    h.store.lock_connection().unwrap().execute(
        "UPDATE conversation_turns SET terminal_state='interrupted', completed_at=?2 WHERE id=?1",
        (&turn, NOW + 7),
    ).unwrap();
    assert_eq!(
        delivery_pump::pass(&h.store, &executors, NOW + 8).unwrap(),
        1
    );
    let sends = host.requests("sends.jsonl");
    assert_eq!(sends.len(), 2);
    assert_eq!(sends[1]["sessionId"], cid);
    assert_eq!(sends[1]["scopeToken"], token);
    assert!(sends[1]["text"].as_str().unwrap().contains("Pivot now"));
    let requests = host.requests("requests.jsonl");
    assert_eq!(
        requests
            .iter()
            .filter(|p| p["op"] == "session.interrupt")
            .count(),
        1
    );
    assert_eq!(
        requests
            .iter()
            .filter(|p| p["op"] == "session.create")
            .count(),
        1
    );
    assert!(!requests
        .iter()
        .any(|p| p["op"] == "session.close" || p["op"] == "session.resume"));
    assert_eq!(row(&h, &mid).delivered_at_ms, Some(NOW + 8));
    assert_eq!(
        h.store
            .verify_conversation_capability(token, NOW + 8)
            .unwrap()
            .unwrap(),
        scope
    );
    assert_eq!(host.bridge.counters().frames_rejected, 0);
    assert_eq!(host.bridge.counters().responses_unmatched, 0);
}

#[test]
fn confirmed_managed_close_settles_the_open_turn() {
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
    managed
        .deliver_prompt(&cid, "Inspect the code", NOW + 2)
        .unwrap();
    assert!(h.store.latest_open_turn_id(&cid).unwrap().is_some());
    assert!(managed.is_quiescent(&cid).unwrap());
    assert!(host
        .requests("requests.jsonl")
        .iter()
        .any(|p| p["op"] == "session.close"));
    assert!(
        h.store.latest_open_turn_id(&cid).unwrap().is_none(),
        "confirmed native closure must settle the durable open turn"
    );
}
