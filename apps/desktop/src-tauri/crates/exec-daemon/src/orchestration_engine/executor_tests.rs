use exec_domain::orchestration::delegate_item::DelegateItem;
use exec_domain::orchestration::service::DelegateRequest;
use exec_domain::orchestration::types::OrchestrationAccess;
use exec_domain::store::mcp_capabilities::CapabilityGrant;
use exec_domain::store::orchestration::lease_held;
use serde_json::json;

use super::executor_managed::TurnEndOutcome;
use super::settle::QUIESCENCE_TIMEOUT_MS;
use super::tests::{item, result_msg, setup, Harness, NOW};
use super::worker_issuer;

fn delegate_one(h: &Harness, it: DelegateItem) -> String {
    h.service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![it],
                window: None,
            },
            NOW,
        )
        .unwrap()
        .receipts[0]
        .worker_id
        .clone()
}

#[test]
fn crash_between_admit_and_launch_recovers() {
    let h = setup();
    delegate_one(&h, item("a", "t"));
    assert_eq!(h.managed.created.lock().unwrap().len(), 0);
    let summary = h.engine.tick(NOW + 10).unwrap();
    assert_eq!((summary.launched, summary.bound), (1, 1));
}

#[test]
fn crash_between_launch_and_bind_recovers() {
    let h = setup();
    delegate_one(&h, item("b", "t"));
    assert_eq!(h.engine.launch_pass(NOW + 1).unwrap(), 1);
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 0);
    assert_eq!(h.engine.bind_pass(NOW + 2).unwrap(), 1);
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 1);
}

#[test]
fn launch_replay_is_idempotent_by_request_key() {
    let h = setup();
    delegate_one(&h, item("g", "t"));
    assert_eq!(h.engine.launch_pass(NOW + 1).unwrap(), 1);
    assert_eq!(h.engine.launch_pass(NOW + 2).unwrap(), 1);
    assert_eq!(h.managed.created.lock().unwrap().len(), 1);
}

#[test]
fn lost_attempt_gets_generation_plus_one_then_fails_after_two_retries() {
    let h = setup();
    let wid = delegate_one(&h, item("r", "t"));
    assert_eq!(
        h.engine.reconcile_pass(NOW + 10).unwrap().retried,
        vec![(wid.clone(), 2)]
    );
    assert_eq!(
        h.engine.reconcile_pass(NOW + 20).unwrap().retried,
        vec![(wid.clone(), 3)]
    );
    assert_eq!(
        h.engine.reconcile_pass(NOW + 30).unwrap().ended,
        vec![(wid, "failed")]
    );
}

#[test]
fn capability_downgraded_to_readback_on_settling_and_revoked_on_finalize() {
    let h = setup();
    delegate_one(&h, item("c", "t"));
    h.engine.tick(NOW + 1).unwrap();
    let cid = h.managed.created.lock().unwrap()[0].conversation_id.clone();
    h.managed.not_quiescent.lock().unwrap().insert(cid.clone());
    h.service
        .send(&cid, &result_msg("res-1", "done"), None, NOW + 2)
        .unwrap();
    h.engine.settle_pass(NOW + 3).unwrap();
    let access: String = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT orchestration FROM mcp_conversation_capabilities WHERE conversation_id=?1",
            (&cid,),
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(access, "readback");
    h.managed.not_quiescent.lock().unwrap().remove(&cid);
    assert_eq!(h.engine.settle_pass(NOW + 4).unwrap(), 1);
}

#[test]
fn turn_end_fallback() {
    let h = setup();
    let wid = delegate_one(&h, item("te", "t"));
    h.engine.tick(NOW + 1).unwrap();
    assert_eq!(
        h.engine
            .on_managed_turn_ended(&wid, 1, true, Some("p"), NOW + 2)
            .unwrap(),
        TurnEndOutcome::InterruptedIgnored
    );
    assert_eq!(
        h.engine
            .on_managed_turn_ended(&wid, 1, false, Some("s1"), NOW + 3)
            .unwrap(),
        TurnEndOutcome::Nudged
    );
    assert_eq!(
        h.engine
            .on_managed_turn_ended(&wid, 1, false, Some("s2"), NOW + 4)
            .unwrap(),
        TurnEndOutcome::FallbackSettled
    );
}

#[test]
fn bind_order() {
    let h = setup();
    delegate_one(&h, item("bo", "t"));
    h.engine.tick(NOW + 1).unwrap();
    assert_eq!(*h.managed.cap_active_at_prompt.lock().unwrap(), vec![true]);
}

#[test]
fn loop_run_conversation_gets_delegate_access_including_pi() {
    let h = setup();
    let token = worker_issuer::issue_loop_run_delegate_capability(
        &h.store,
        "user-1",
        "thread-1",
        "run-loop-pi",
        "conv-loop-pi",
        NOW,
    )
    .unwrap();
    let scope = h
        .store
        .verify_conversation_capability(&token, NOW + 1)
        .unwrap()
        .unwrap();
    assert_eq!(scope.orchestration, OrchestrationAccess::Delegate);
    let mut pi_item = item("pi_child", "run pi child");
    pi_item.role = None;
    pi_item.spec = Some(json!({ "instructions": "use pi", "agent": "pi" }));
    h.service
        .delegate(
            "conv-loop-pi",
            &DelegateRequest {
                items: vec![pi_item],
                window: None,
            },
            NOW + 2,
        )
        .unwrap();
}

#[test]
fn task_threads_get_no_orchestration_access() {
    let h = setup();
    worker_issuer::ensure_conversation_row(
        &h.store,
        "user-1",
        "thread-1",
        "conv-task",
        "codex",
        NOW,
    )
    .unwrap();
    let grant = CapabilityGrant {
        run_id: None,
        orchestration: OrchestrationAccess::None,
        deadline_at_ms: NOW + 60_000,
    };
    let token = h
        .store
        .issue_conversation_capability("user-1", "thread-1", "conv-task", &grant, NOW)
        .unwrap();
    let scope = h
        .store
        .verify_conversation_capability(&token, NOW + 1)
        .unwrap()
        .unwrap();
    assert_eq!(scope.orchestration, OrchestrationAccess::None);
    let err = h
        .service
        .delegate(
            "conv-task",
            &DelegateRequest {
                items: vec![item("x", "no access")],
                window: None,
            },
            NOW + 2,
        )
        .unwrap_err();
    assert_eq!(err.code, "not_found");
}

#[test]
fn settle_quiescence() {
    let h = setup();
    let mut writer = item("writer", "edit files");
    writer.role = Some("implementer".into());
    let wid = delegate_one(&h, writer);
    h.engine.tick(NOW + 1).unwrap();
    let cid = h.managed.created.lock().unwrap()[0].conversation_id.clone();
    h.managed.not_quiescent.lock().unwrap().insert(cid.clone());
    h.service
        .send(&cid, &result_msg("r-q", "done"), None, NOW + 2)
        .unwrap();
    h.engine.settle_pass(NOW + 10).unwrap();
    assert!(lease_held(&h.store.lock_connection().unwrap(), "thread-1").unwrap());
    h.engine
        .settle_pass(NOW + 2 + QUIESCENCE_TIMEOUT_MS + 1)
        .unwrap();
    assert!(lease_held(&h.store.lock_connection().unwrap(), "thread-1").unwrap());
    let code: Option<String> = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT failure_code FROM orchestration_worker_attempts WHERE worker_id=?1",
            (&wid,),
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(code.as_deref(), Some("quiescence_unconfirmed"));
}
