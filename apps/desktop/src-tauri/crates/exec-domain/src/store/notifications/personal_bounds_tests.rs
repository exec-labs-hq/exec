//! Noisy but accepted text must be cleaned before the raw size gate.
use super::personal_tests::personal;
use crate::orchestration::message::MessageKind;

/// Invariant: a personal row's text is cleaned and bounded before it is
/// serialized into `NotificationWrite.params`, so raw SQL-bounded text that
/// cleans to a short line can never trip the 4096-byte guard and roll back the
/// whole pass.
#[test]
fn noisy_accepted_text_does_not_abort_the_pass() {
    let s = personal();
    let title = "👨‍👩‍👧‍👦".repeat(40);
    let noise = "\u{1}".repeat(600);
    {
        let connection = s.store.lock_connection().unwrap();
        connection
            .execute(
                "UPDATE conversations SET title=?1 WHERE id='conversation-1'",
                [&title],
            )
            .unwrap();
        connection
            .execute_batch(
                "UPDATE orchestration_worker_attempts SET state='failed',ended_at_ms=1000,
                   failure_code='rate_limited' WHERE worker_id='worker-b';
                 UPDATE orchestration_workers SET state='failed' WHERE id='worker-b';",
            )
            .unwrap();
    }
    s.insert(&s.message(&s.a, &s.root, MessageKind::Question, &noise, "q1"));
    let open = s
        .store
        .reconcile_personal_notifications(
            "user-1",
            crate::store::orchestration::message_fixture::NOW + 5,
        )
        .expect("one noisy message must not abort the pass");
    assert_eq!(open, 2);
    assert_eq!(s.count("SELECT COUNT(*) FROM notifications"), 2);
    let params: String = s
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT params FROM notifications WHERE kind='personal.work.needs_answer'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let display = &serde_json::from_str::<serde_json::Value>(&params).unwrap()["display"];
    assert!(display["inboxTitle"].as_str().unwrap().chars().count() <= 80);
    assert_eq!(
        display["inboxBody"],
        "Open the chat to read the question and reply."
    );
}
