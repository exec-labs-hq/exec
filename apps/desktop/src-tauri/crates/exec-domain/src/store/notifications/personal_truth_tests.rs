//! A personal notice says only what durable state proves.
use super::personal_tests::personal;
use super::*;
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
fn only_an_explicit_report_is_ready_and_the_copy_promises_nothing_about_files() {
    let s = personal();
    finish(&s, ResultSource::Fallback);
    assert_eq!(
        pass(&s, NOW + 5),
        0,
        "a fallback is finished work, not a report"
    );
    let s = personal();
    finish(&s, ResultSource::Reported);
    assert_eq!(pass(&s, NOW + 5), 1);
    let params: String = s
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT params FROM notifications WHERE kind='personal.work.ready'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let display = DisplaySnapshot::from_saved(&params).unwrap();
    assert_eq!(display.title, "Work finished");
    for text in [&display.inbox_body, &display.native_body] {
        assert!(!text.contains("result") && !text.contains("file") && !text.contains("ready"));
    }
}
