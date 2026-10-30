//! Open questions stay open until exactly one thing closes them.

use super::message_fixture::{swarm, Swarm, NOW};
use super::{
    count_open_questions_from, open_questions_to, resolve_question, resolve_questions_about,
    resolve_questions_from, InsertOutcome, MessageRow, NewMessage, Sender,
};
use crate::orchestration::message::{Authority, MessageKind, Relation, Resolution, SenderKind};

fn ask(swarm: &Swarm, from: &super::message_fixture::Agent, key: &str) -> MessageRow {
    swarm.insert(&swarm.message(from, &swarm.root, MessageKind::Question, "Which one?", key))
}

fn open_count(swarm: &Swarm, from_path: &str) -> i64 {
    count_open_questions_from(
        &swarm.store.lock_connection().unwrap(),
        &swarm.run_id,
        from_path,
    )
    .unwrap()
}

fn resolution_of(swarm: &Swarm, question: &MessageRow) -> Option<String> {
    swarm
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT resolution FROM orchestration_messages WHERE message_id = ?1",
            [&question.message_id],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn a_question_is_open_until_exactly_one_resolution() {
    let swarm = swarm();
    let question = ask(&swarm, &swarm.a, "q1");
    let connection = swarm.store.lock_connection().unwrap();

    let open = open_questions_to(&connection, &swarm.root.id).unwrap();
    assert_eq!(open, std::slice::from_ref(&question));
    drop(connection);
    assert_eq!(open_count(&swarm, "/root/a"), 1);

    let connection = swarm.store.lock_connection().unwrap();
    assert!(resolve_question(
        &connection,
        &question.message_id,
        Resolution::Answered,
        NOW + 1
    )
    .unwrap());
    assert!(
        !resolve_question(
            &connection,
            &question.message_id,
            Resolution::Expired,
            NOW + 2
        )
        .unwrap(),
        "a second answer arrives too late"
    );
    assert!(open_questions_to(&connection, &swarm.root.id)
        .unwrap()
        .is_empty());
    drop(connection);
    assert_eq!(open_count(&swarm, "/root/a"), 0);
    assert_eq!(
        resolution_of(&swarm, &question).as_deref(),
        Some("answered")
    );
}

#[test]
fn only_a_question_can_be_resolved() {
    let swarm = swarm();
    let hint = swarm.insert(&swarm.message(&swarm.a, &swarm.root, MessageKind::Hint, "fyi", "h1"));
    let connection = swarm.store.lock_connection().unwrap();

    assert!(!resolve_question(&connection, &hint.message_id, Resolution::Answered, NOW).unwrap());
    assert!(!resolve_question(&connection, "no_such_message", Resolution::Answered, NOW).unwrap());
}

#[test]
fn a_stopped_asker_closes_its_own_questions_and_nobody_elses() {
    let swarm = swarm();
    let first = ask(&swarm, &swarm.a, "q1");
    ask(&swarm, &swarm.a, "q2");
    let other = ask(&swarm, &swarm.b, "q3");

    let closed = resolve_questions_from(
        &swarm.store.lock_connection().unwrap(),
        &swarm.run_id,
        "/root/a",
        Resolution::Stopped,
        NOW,
    )
    .unwrap();

    assert_eq!(closed, 2);
    assert_eq!(resolution_of(&swarm, &first).as_deref(), Some("stopped"));
    assert_eq!(open_count(&swarm, "/root/a"), 0);
    assert_eq!(open_count(&swarm, "/root/b"), 1);
    assert_eq!(resolution_of(&swarm, &other), None);
}

#[test]
fn a_replaced_attempt_closes_its_questions_as_retried() {
    let swarm = swarm();
    let question = ask(&swarm, &swarm.a, "q1");

    resolve_questions_from(
        &swarm.store.lock_connection().unwrap(),
        &swarm.run_id,
        "/root/a",
        Resolution::Retried,
        NOW,
    )
    .unwrap();

    assert_eq!(resolution_of(&swarm, &question).as_deref(), Some("retried"));
}

#[test]
fn a_question_about_a_worker_closes_with_that_worker() {
    let swarm = swarm();
    let permission = swarm.insert(&NewMessage {
        from: Sender {
            kind: SenderKind::System,
            worker_id: None,
            generation: None,
            path: "system",
        },
        relation: Relation::System,
        authority: Authority::Advisory,
        about_worker_id: Some(&swarm.leaf.id),
        ..swarm.message(
            &swarm.a,
            &swarm.root,
            MessageKind::Question,
            "Allow it?",
            "perm",
        )
    });
    let own = ask(&swarm, &swarm.a, "q1");
    let connection = swarm.store.lock_connection().unwrap();

    let closed = resolve_questions_about(
        &connection,
        &swarm.run_id,
        &swarm.leaf.id,
        Resolution::Stopped,
        NOW,
    )
    .unwrap();
    drop(connection);

    assert_eq!(closed, 1);
    assert_eq!(
        resolution_of(&swarm, &permission).as_deref(),
        Some("stopped")
    );
    assert_eq!(resolution_of(&swarm, &own), None);
}

#[test]
fn a_replayed_question_is_not_a_second_open_question() {
    let swarm = swarm();
    let new = swarm.message(
        &swarm.a,
        &swarm.root,
        MessageKind::Question,
        "Which one?",
        "q1",
    );
    swarm.insert(&new);
    assert!(matches!(swarm.send(&new), InsertOutcome::Replayed(_)));
    assert_eq!(open_count(&swarm, "/root/a"), 1);
}
