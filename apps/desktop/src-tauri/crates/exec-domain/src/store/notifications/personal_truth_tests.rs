//! A personal notice says only what durable state proves.
use super::personal_tests::personal;
use crate::orchestration::message::{MessageKind, ResultSource};
use crate::store::orchestration::message_fixture::{Swarm, NOW};
use crate::store::orchestration::NewMessage;

fn pass(s: &Swarm, at: i64) -> usize {
    s.store
        .reconcile_personal_notifications("user-1", at)
        .unwrap()
}

fn count(s: &Swarm, kind: &str) -> i64 {
    s.count(&format!(
        "SELECT COUNT(*) FROM notifications WHERE kind='{kind}' AND resolved_at_ms IS NULL"
    ))
}

fn finish(s: &Swarm, source: ResultSource) {
    let base = s.message(&s.a, &s.root, MessageKind::Result, "Done", "r1");
    s.insert(&NewMessage {
        result_source: Some(source),
        ..base
    });
    s.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE orchestration_worker_attempts SET state='succeeded',ended_at_ms=1700000000000 WHERE worker_id='worker-a';
             UPDATE orchestration_workers SET state='completed' WHERE id='worker-a';",
        )
        .unwrap();
}

#[test]
fn a_failure_that_is_still_current_stays_open_however_old_it_is() {
    let s = personal();
    s.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE orchestration_worker_attempts SET state='failed',ended_at_ms=1000 WHERE worker_id='worker-a';
             UPDATE orchestration_workers SET state='failed' WHERE id='worker-a';",
        )
        .unwrap();
    let months = NOW + 90 * 24 * 60 * 60 * 1000;
    assert_eq!(pass(&s, months), 1);
    assert_eq!(count(&s, "personal.work.failed"), 1);
    assert_eq!(pass(&s, months + 1), 1);
    assert_eq!(count(&s, "personal.work.failed"), 1);
}

#[test]
fn a_finished_worker_is_never_a_notification_whether_it_reported_or_not() {
    for source in [ResultSource::Fallback, ResultSource::Reported] {
        let s = personal();
        finish(&s, source);
        assert_eq!(pass(&s, NOW + 5), 0);
        assert_eq!(s.count("SELECT COUNT(*) FROM notifications"), 0);
    }
}

#[test]
fn a_failure_caused_by_earlier_work_is_not_a_second_notification() {
    let s = personal();
    s.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE orchestration_worker_attempts SET state='failed',ended_at_ms=1000,failure_code='reported_failed' WHERE worker_id='worker-a';
             UPDATE orchestration_workers SET state='failed' WHERE id='worker-a';
             UPDATE orchestration_worker_attempts SET state='failed',ended_at_ms=1000,failure_code='dependency_failed' WHERE worker_id='worker-b';
             UPDATE orchestration_workers SET state='failed' WHERE id='worker-b';",
        )
        .unwrap();
    assert_eq!(pass(&s, NOW + 5), 1, "only the root cause is listed");
    assert_eq!(count(&s, "personal.work.failed"), 1);
}
