use super::super::send_fixture::bound_swarm;
use super::super::{acquire_lease, ensure_gate_open, lease_held, DelegationReceiptRequest};
use crate::orchestration::message::MessageKind;

const NOW: i64 = super::super::message_fixture::NOW;

#[test]
fn retained_lease_failure_settles_receipt_and_durably_cancels_surviving_descendants() {
    let s = bound_swarm();
    s.exec(
        "UPDATE orchestration_workers SET role='orchestrator',planner=1 WHERE id=?1",
        [&s.a.id],
    );
    let receipt = s
        .store
        .create_delegation_receipt(&DelegationReceiptRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "conversation-1",
            role_id: "test",
            task: "Inspect",
            idempotency_key: None,
            now_ms: NOW,
        })
        .unwrap()
        .receipt;
    s.exec(
        "UPDATE orchestration_delegation_receipts SET state='started',worker_id=?2 WHERE id=?1",
        [&receipt.id, &s.a.id],
    );
    acquire_lease(
        &s.store.lock_connection().unwrap(),
        "thread-1",
        &s.a.id,
        1,
        NOW,
    )
    .unwrap();

    assert!(s
        .store
        .fail_unquiesced_worker_attempt(&s.a.id, 1, NOW + 1)
        .unwrap());
    assert!(ensure_gate_open(&s.store.lock_connection().unwrap(), &s.a.id).is_err());
    assert!(lease_held(&s.store.lock_connection().unwrap(), "thread-1").unwrap());
    let state: (String, String) = s
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state,failure_code FROM orchestration_delegation_receipts WHERE id=?1",
            [&receipt.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(state, ("settled".into(), "quiescence_unconfirmed".into()));
    let stops = s.store.pending_stop_operations().unwrap();
    assert_eq!(stops.len(), 1);
    assert!(stops[0]
        .targets
        .iter()
        .any(|target| target.worker_id == s.leaf.id));
    assert!(!s
        .store
        .fail_unquiesced_worker_attempt(&s.a.id, 1, NOW + 2)
        .unwrap());
    assert_eq!(s.store.pending_stop_operations().unwrap().len(), 1);
}

#[test]
fn retained_failure_effects_roll_back_together_if_the_parent_notice_cannot_commit() {
    let s = bound_swarm();
    s.insert(&s.message(
        &s.a,
        &s.root,
        MessageKind::Question,
        "Which option?",
        "question",
    ));
    acquire_lease(
        &s.store.lock_connection().unwrap(),
        "thread-1",
        &s.a.id,
        1,
        NOW,
    )
    .unwrap();
    s.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_settled_notice BEFORE INSERT ON orchestration_messages
         WHEN NEW.event='settled' BEGIN SELECT RAISE(ABORT,'injected notice failure'); END;",
        )
        .unwrap();
    assert!(s
        .store
        .fail_unquiesced_worker_attempt(&s.a.id, 1, NOW + 1)
        .is_err());
    let connection = s.store.lock_connection().unwrap();
    let attempt: String = connection
        .query_row(
            "SELECT state FROM orchestration_worker_attempts WHERE worker_id=?1 AND generation=1",
            [&s.a.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(attempt, "running");
    assert!(ensure_gate_open(&connection, &s.a.id).is_ok());
    let resolution: Option<String> = connection.query_row(
        "SELECT resolution FROM orchestration_messages WHERE from_worker_id=?1 AND kind='question'",
        [&s.a.id], |row| row.get(0),
    ).unwrap();
    assert_eq!(resolution, None);
    assert!(lease_held(&connection, "thread-1").unwrap());
}

#[test]
fn stale_generation_cannot_fail_the_current_attempt_or_release_its_fence() {
    let s = bound_swarm();
    acquire_lease(
        &s.store.lock_connection().unwrap(),
        "thread-1",
        &s.a.id,
        1,
        NOW,
    )
    .unwrap();
    assert!(!s
        .store
        .fail_unquiesced_worker_attempt(&s.a.id, 2, NOW + 1)
        .unwrap());
    assert_eq!(
        s.count("SELECT COUNT(*) FROM orchestration_worker_attempts WHERE state='failed'"),
        0
    );
    assert!(lease_held(&s.store.lock_connection().unwrap(), "thread-1").unwrap());
}
