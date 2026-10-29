//! What a new daemon epoch does with workers whose processes are gone (T6).

use super::delegate::ReceiptState;
use super::message::MessageKind;
use super::service_delegate_fixture::{delegation, role, writer, Delegation, ROOT_CONVERSATION};

const NOW: i64 = 1_700_000_000_000;

/// The fixture's own three workers are running too. End them, so only the worker under test is live.
fn only(d: &Delegation) {
    for id in [&d.swarm.a.id, &d.swarm.b.id, &d.swarm.leaf.id] {
        d.swarm
            .store
            .settle_worker_attempt(id, 1, "stopped", Some("test"), NOW)
            .unwrap();
    }
}

#[test]
fn a_restart_gives_a_lost_worker_another_attempt_that_keeps_its_place_and_its_pen() {
    let d = delegation();
    only(&d);
    let ids = d.start(vec![writer("w1")]);
    d.say(&ids[0], "parent", MessageKind::Question, "q1", None)
        .unwrap();
    let before = d.count("SELECT fence FROM worktree_write_leases");

    let report = d.swarm.store.orchestration_reconcile(NOW).unwrap();

    assert_eq!(report.retried, [(ids[0].clone(), 2)]);
    assert!(report.ended.is_empty());
    assert_eq!(
        d.text(&format!(
            "SELECT state FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )),
        "starting"
    );
    assert_eq!(
        d.count(&format!(
            "SELECT current_generation FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )),
        2
    );
    assert_eq!(
        d.count(&format!(
            "SELECT retry_count FROM orchestration_workers WHERE id = '{}'",
            ids[0]
        )),
        1
    );
    assert_eq!(d.text(&format!("SELECT failure_code FROM orchestration_worker_attempts WHERE worker_id = '{}' AND generation = 1", ids[0])), "lost");
    assert_eq!(d.text(&format!("SELECT state FROM orchestration_worker_attempts WHERE worker_id = '{}' AND generation = 2", ids[0])), "admitting");
    assert_eq!(
        d.count("SELECT holder_generation FROM worktree_write_leases"),
        2,
        "the pen moves to the new attempt"
    );
    assert_eq!(
        d.count("SELECT fence FROM worktree_write_leases"),
        before,
        "without a new fence"
    );
    assert_eq!(
        d.text("SELECT resolution FROM orchestration_messages WHERE kind = 'question'"),
        "retried"
    );
    assert_eq!(
        d.count(&format!(
            "SELECT revoked_at_ms IS NOT NULL FROM mcp_conversation_capabilities WHERE conversation_id = '{}'",
            d.conversation_of(&ids[0])
        )),
        1,
        "the lost session's capability is dead"

    );
}

#[test]
fn a_worker_lost_three_times_fails_with_its_reason() {
    let d = delegation();
    only(&d);
    let ids = d.start(vec![role("r1", "reviewer")]);
    for round in 0..2 {
        let report = d.swarm.store.orchestration_reconcile(NOW + round).unwrap();
        assert_eq!(report.retried.len(), 1, "round {round}");
        d.swarm
            .store
            .bind_worker_attempt(&ids[0], round + 2, None, None, NOW)
            .unwrap();
    }
    let last = d.swarm.store.orchestration_reconcile(NOW + 9).unwrap();
    assert_eq!(last.ended, [(ids[0].clone(), "failed")]);
    assert_eq!(
        d.text(&format!("SELECT failure_code FROM orchestration_worker_attempts WHERE worker_id = '{}' AND generation = 3", ids[0])),
        "retries_exhausted"
    );
}

#[test]
fn a_worker_that_had_reported_finishes_as_it_reported_and_is_never_run_again() {
    let d = delegation();
    only(&d);
    let ids = d.start(vec![
        role("done", "reviewer"),
        role("quit", "reviewer"),
        role("cut", "reviewer"),
    ]);
    d.say(&ids[0], "parent", MessageKind::Result, "ok", None)
        .unwrap();
    let mut failed = super::outgoing::Outgoing {
        to: "parent".into(),
        kind: MessageKind::Result,
        text: "no".into(),
        re: None,
        interrupt: false,
        artifacts: vec![],
        outcome: Some(super::message::Outcome::Failed),
        metrics: None,
        key: "bad".into(),
    };
    failed.key = "bad".into();
    d.service
        .send(&d.conversation_of(&ids[1]), &failed, None, NOW)
        .unwrap();
    d.swarm
        .store
        .orchestration_stop(
            ROOT_CONVERSATION,
            "/root/cut",
            crate::store::orchestration::StopMode::Stop,
            NOW,
        )
        .unwrap();

    let report = d.swarm.store.orchestration_reconcile(NOW).unwrap();

    assert!(report.retried.is_empty());
    let states: Vec<_> = ids
        .iter()
        .map(|id| {
            d.text(&format!(
                "SELECT state FROM orchestration_workers WHERE id = '{id}'"
            ))
        })
        .collect();
    assert_eq!(states, ["completed", "failed", "stopped"]);
    assert_eq!(
        d.swarm.store.orchestration_reconcile(NOW + 1).unwrap(),
        Default::default(),
        "nothing left to recover"
    );
}

#[test]
fn a_restart_leaves_a_queued_item_queued_and_a_waiting_writer_waiting() {
    let d = delegation();
    let reply = d.delegate(vec![writer("w1"), writer("w2")]).unwrap();
    assert_eq!(reply.receipts[1].state, ReceiptState::Queued);
    d.swarm.store.orchestration_reconcile(NOW).unwrap();
    assert_eq!(
        d.count("SELECT COUNT(*) FROM orchestration_queued_requests"),
        1
    );
}
