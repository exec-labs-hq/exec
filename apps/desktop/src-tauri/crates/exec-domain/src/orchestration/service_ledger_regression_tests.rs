//! Regression coverage for successive isolated races and global write leases.

use super::delegate::ReceiptState;
use super::service::{DelegateRequest, Ending};
use super::service_delegate_fixture::{delegation, racer, role, writer, ROOT_CONVERSATION};
use crate::store::orchestration::ControlRunRequest;

const NOW: i64 = 1_700_000_000_000;

#[test]
fn distinct_rsi_rounds_can_each_promote_but_a_round_cannot_promote_twice() {
    let d = delegation();
    let ids = d.start(vec![racer("first_a"), racer("first_b")]);
    for id in &ids {
        d.seed(id);
    }
    // Keep a completed loser's files even after the first winner was cleaned.
    d.say(
        &ids[1],
        "parent",
        super::message::MessageKind::Result,
        "done",
        Some(&"d".repeat(40)),
    )
    .unwrap();
    d.finalize(&ids[1], Ending::Reported).unwrap();
    *d.fakes.worktrees.fail_prune.lock().unwrap() = true;
    d.service
        .promote(ROOT_CONVERSATION, "/root/first_a", NOW + 10)
        .unwrap();
    d.swarm
        .store
        .orchestration_record_pruned(&[ids[0].clone()], NOW + 11)
        .unwrap();
    assert_eq!(
        d.service
            .promote(ROOT_CONVERSATION, "/root/first_b", NOW + 12)
            .unwrap_err()
            .code,
        "already_promoted"
    );
    *d.fakes.worktrees.fail_prune.lock().unwrap() = false;
    d.swarm
        .store
        .orchestration_record_pruned(&[ids[1].clone()], NOW + 13)
        .unwrap();
    let reply = d
        .service
        .delegate(
            ROOT_CONVERSATION,
            &DelegateRequest {
                items: vec![racer("second_a"), racer("second_b")],
                window: None,
            },
            NOW + 20,
        )
        .unwrap();
    for r in &reply.receipts {
        d.bind(&r.worker_id, true);
        d.seed(&r.worker_id);
    }
    let promoted = d
        .service
        .promote(ROOT_CONVERSATION, "/root/second_b", NOW + 30)
        .unwrap();
    assert_eq!(promoted.winner_path, "/root/second_b");
    assert_eq!(
        d.service
            .promote(ROOT_CONVERSATION, "/root/second_a", NOW + 31)
            .unwrap_err()
            .code,
        "already_promoted"
    );
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_workers WHERE promoted_at_ms IS NOT NULL"),
        2
    );
}

#[test]
fn another_runs_writer_queues_while_its_reader_starts_in_the_same_worktree() {
    let d = delegation();
    d.start(vec![writer("first_writer")]);
    d.swarm.exec("INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at,swarm_enabled) VALUES('other-control','thread-1','user-1','Other','codex','generated',1,1,1)", []);
    let other = d
        .swarm
        .store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "other-control",
            objective: "Independent work",
            now_ms: NOW,
        })
        .unwrap();
    assert_ne!(other.run_id, d.swarm.run_id);
    let reply = d
        .delegate_from(
            "other-control",
            vec![writer("second_writer"), role("reader", "reviewer")],
            None,
        )
        .unwrap();
    assert_eq!(reply.receipts[0].state, ReceiptState::Queued);
    assert_eq!(
        reply.receipts[0].reason_code.as_deref(),
        Some("writer_busy")
    );
    assert_eq!(reply.receipts[1].state, ReceiptState::Starting);
    assert_eq!(
        d.count("SELECT COUNT(*) FROM worktree_write_leases WHERE worktree_key = 'thread-1'"),
        1
    );
}

#[test]
fn promotion_retires_the_cohorts_queued_isolated_candidates() {
    let d = delegation();
    let mut queued = racer("queued");
    queued.depends_on = vec!["reader".into()];
    let reply = d
        .delegate(vec![racer("running"), role("reader", "reviewer"), queued])
        .unwrap();
    assert_eq!(reply.receipts[0].state, ReceiptState::Starting);
    assert_eq!(reply.receipts[2].state, ReceiptState::Blocked);
    d.bind(&reply.receipts[0].worker_id, true);
    d.seed(&reply.receipts[0].worker_id);
    d.service
        .promote(ROOT_CONVERSATION, "/root/running", NOW + 10)
        .unwrap();
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_queued_requests WHERE isolation = 'worktree'"),
        0
    );
    assert_eq!(
        d.text("SELECT state FROM orchestration_workers WHERE path = '/root/queued'"),
        "stopped"
    );
    assert_eq!(d.count("SELECT COUNT(*) FROM worktree_write_leases"), 0);
    assert_eq!(
        d.text("SELECT state FROM orchestration_workers WHERE path = '/root/reader'"),
        "starting"
    );
    let mut replay = racer("queued");
    replay.depends_on = vec!["reader".into()];
    let receipt = d.delegate(vec![replay]).unwrap();
    assert_eq!(receipt.receipts[0].worker_id, reply.receipts[2].worker_id);
    let later = d
        .service
        .delegate(
            ROOT_CONVERSATION,
            &DelegateRequest {
                items: vec![racer("later")],
                window: None,
            },
            NOW + 20,
        )
        .unwrap();
    d.bind(&later.receipts[0].worker_id, true);
    d.seed(&later.receipts[0].worker_id);
    assert_eq!(
        d.service
            .promote(ROOT_CONVERSATION, "/root/later", NOW + 30)
            .unwrap()
            .winner_path,
        "/root/later"
    );
}
