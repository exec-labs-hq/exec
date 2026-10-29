//! The limits of a delegate call: writers, worktrees, budget, queue, and who may call.

use super::delegate::ReceiptState;
use super::service_delegate_fixture::{delegation, racer, role, writer};

#[test]
fn only_one_writer_runs_in_a_worktree_and_the_other_waits_naming_it() {
    let d = delegation();
    let reply = d
        .delegate(vec![writer("w1"), writer("w2"), role("r1", "reviewer")])
        .unwrap();

    assert_eq!(reply.receipts[0].state, ReceiptState::Starting);
    let waiting = &reply.receipts[1];
    assert_eq!(waiting.state, ReceiptState::Queued);
    assert_eq!(waiting.reason_code.as_deref(), Some("writer_busy"));
    assert_eq!(waiting.waiting_on.as_deref(), Some("/root/w1"));
    assert_eq!(
        reply.receipts[2].state,
        ReceiptState::Starting,
        "readers run beside the writer"
    );
    let holder: String = d
        .swarm
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT holder_worker_id FROM worktree_write_leases WHERE worktree_key = 'thread-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(holder, reply.receipts[0].worker_id);
}

#[test]
fn a_chat_holding_the_pen_hands_it_over_when_it_delegates_a_writer() {
    let d = delegation();
    {
        let c = d.swarm.store.lock_connection().unwrap();
        crate::store::orchestration::acquire_as_parent(
            &c,
            "thread-1",
            &d.swarm.root.id,
            1,
            crate::store::orchestration::message_fixture::NOW,
        )
        .unwrap()
        .unwrap();
    }
    let reader = d.delegate(vec![role("r1", "reviewer")]).unwrap();
    assert!(!reader.lease_released, "a reader needs no pen");
    let reply = d.delegate(vec![writer("w1")]).unwrap();
    assert!(reply.lease_released);
    assert_eq!(
        reply.receipts[0].state,
        ReceiptState::Starting,
        "the pen was free for the writer"
    );
}

#[test]
fn an_isolated_race_gets_a_worktree_a_lease_and_a_port_each_and_a_fifth_waits_for_room() {
    let d = delegation();
    let reply = d
        .delegate(vec![
            racer("opt_a"),
            racer("opt_b"),
            racer("opt_c"),
            racer("opt_d"),
        ])
        .unwrap();

    let ports: Vec<_> = reply.receipts.iter().map(|r| r.port_offset).collect();
    assert_eq!(ports, [Some(10), Some(20), Some(30), Some(40)]);
    for receipt in &reply.receipts {
        assert_eq!(receipt.state, ReceiptState::Starting);
        assert_eq!(
            receipt.worktree_id.as_deref(),
            Some(format!("wt_{}", receipt.worker_id).as_str())
        );
    }
    assert_eq!(
        d.count("SELECT COUNT(*) FROM worktree_write_leases WHERE worktree_key LIKE 'wt_%'"),
        4,
        "a lease each, none on the chat's worktree"
    );
    assert_eq!(d.code(vec![racer("opt_e")]), "worktree_cohort_full");
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_queued_requests"),
        0
    );
}

#[test]
fn isolation_is_refused_when_switched_off_and_below_the_root() {
    let d = delegation();
    d.sources.set(|s| s.rsi_swarm_enabled = false);
    assert_eq!(d.code(vec![racer("opt_a")]), "rsi_swarm_disabled");
    d.sources.set(|s| s.rsi_swarm_enabled = true);

    d.make_lead(&d.swarm.a.id);
    let from_a = d.delegate_from("conv-worker-a", vec![racer("opt_a")], None);
    assert_eq!(from_a.unwrap_err().code, "nested_worktree_not_allowed");
    let shared = d
        .delegate_from("conv-worker-a", vec![role("helper", "reviewer")], None)
        .unwrap();
    assert_eq!(shared.receipts[0].path, "/root/a/helper");
}

#[test]
fn a_call_past_the_run_budget_is_refused_whole_with_what_is_left() {
    let d = delegation();
    d.swarm
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET item_budget = 2 WHERE id = ?1",
            [&d.swarm.run_id],
        )
        .unwrap();
    d.delegate(vec![role("r1", "reviewer")]).unwrap();
    let refusal = d
        .delegate(vec![role("r2", "reviewer"), role("r3", "reviewer")])
        .unwrap_err();
    assert_eq!(refusal.code, "run_budget_exceeded");
    assert_eq!(refusal.details["budgetLeft"], 1);
    assert!(!refusal.retryable);
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_workers WHERE name IN ('r2','r3')"),
        0,
        "nothing created"
    );
    assert!(d.delegate(vec![role("r2", "reviewer")]).is_ok());
}

#[test]
fn the_queue_is_bounded_per_parent() {
    let d = delegation();
    {
        let c = d.swarm.store.lock_connection().unwrap();
        let mut insert = c.prepare(
            "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,
               created_at_ms,parent_worker_id,tree_role,parent_run_id)
             SELECT ?1,'user-1','thread-1','conversation-1','r','t','t',1,id,'worker',run_id FROM orchestration_workers WHERE path = '/root'").unwrap();
        for n in 0..2000 {
            insert.execute([format!("filler_{n}")]).unwrap();
        }
    }
    let refusal = d.delegate(vec![role("one_more", "reviewer")]).unwrap_err();
    assert_eq!((refusal.code, refusal.retryable), ("queue_full", true));
}

#[test]
fn only_a_lead_that_is_still_open_may_delegate() {
    let d = delegation();
    let worker = d
        .delegate_from("conv-worker-b", vec![role("x1", "reviewer")], None)
        .unwrap_err();
    assert_eq!(
        worker.code, "not_allowed",
        "a leaf has no right to delegate"
    );
    let nobody = d
        .delegate_from("conv-nobody", vec![role("x1", "reviewer")], None)
        .unwrap_err();
    assert_eq!(nobody.code, "not_found");

    d.make_lead(&d.swarm.a.id);
    d.swarm
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET children_closed_at_ms = 1 WHERE id = ?1",
            [&d.swarm.a.id],
        )
        .unwrap();
    assert_eq!(
        d.delegate_from("conv-worker-a", vec![role("x1", "reviewer")], None)
            .unwrap_err()
            .code,
        "parent_closed"
    );
    let below = d.delegate_from(
        super::service_delegate_fixture::ROOT_CONVERSATION,
        vec![role("fine", "reviewer")],
        None,
    );
    assert!(below.is_ok(), "closing a lead does not close its parent");
}
