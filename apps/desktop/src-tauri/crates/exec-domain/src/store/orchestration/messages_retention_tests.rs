//! Retention forgets read chatter and never forgets what a reader still needs.

use super::message_fixture::{swarm, Swarm, NOW};
use super::{acknowledge_through, prune_run_messages};
use crate::orchestration::delegation_policy::{RUN_MESSAGES_MAX, STATUS_RETENTION_MS};
use crate::orchestration::message::MessageKind;

fn prune(swarm: &Swarm) -> usize {
    prune_run_messages(&swarm.store.lock_connection().unwrap(), &swarm.run_id, NOW).unwrap()
}

fn acknowledge_all(swarm: &Swarm) {
    let connection = swarm.store.lock_connection().unwrap();
    acknowledge_through(&connection, &swarm.root.id, i64::MAX, NOW).unwrap();
}

fn remaining(swarm: &Swarm) -> Vec<i64> {
    let connection = swarm.store.lock_connection().unwrap();
    let mut statement = connection
        .prepare("SELECT run_seq FROM orchestration_messages ORDER BY run_seq")
        .unwrap();
    let rows = statement
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    rows
}

/// Hints from `/root/a` to the root at sequences `first..=last`, written directly
/// because the cap is large and the ledger's own inserts are what they are testing.
fn bulk_hints(swarm: &Swarm, first: i64, last: i64) {
    let connection = swarm.store.lock_connection().unwrap();
    connection
        .execute(
            "WITH RECURSIVE n(i) AS (SELECT ?3 UNION ALL SELECT i + 1 FROM n WHERE i < ?4)
             INSERT INTO orchestration_messages(
               message_id,run_id,run_seq,from_kind,from_path,to_worker_id,to_path,relation,kind,
               authority,text,idempotency_key,created_at_ms)
             SELECT 'bulk_' || i, ?1, i, 'agent', '/root/a', ?2, '/root', 'child', 'hint',
                    'advisory', 'x', 'bulk-' || i, 1 FROM n",
            rusqlite::params![swarm.run_id, swarm.root.id, first, last],
        )
        .unwrap();
    connection
        .execute("UPDATE runs SET message_seq = ?1", [last])
        .unwrap();
}

fn status_at(swarm: &Swarm, from_path: &str, key: &str, at_ms: i64) {
    let mut new = swarm.message(&swarm.a, &swarm.root, MessageKind::Status, "ok", key);
    new.from.path = from_path;
    new.now_ms = at_ms;
    swarm.insert(&new);
}

#[test]
fn old_read_status_is_forgotten_but_unread_and_recent_status_stays() {
    let swarm = swarm();
    let old = NOW - STATUS_RETENTION_MS - 1;
    status_at(&swarm, "/root/a", "s1", old); // old, read
    status_at(&swarm, "/root/b", "s2", NOW); // recent, read
    status_at(&swarm, "/root/leaf", "s3", old); // old, unread
    let connection = swarm.store.lock_connection().unwrap();
    acknowledge_through(&connection, &swarm.root.id, 2, NOW).unwrap();
    drop(connection);

    assert_eq!(prune(&swarm), 1);
    assert_eq!(remaining(&swarm), [2, 3]);
}

#[test]
fn acknowledged_orders_are_not_status_and_are_not_forgotten_by_age() {
    let swarm = swarm();
    let mut order = swarm.message(&swarm.b, &swarm.root, MessageKind::Directive, "go", "d1");
    order.now_ms = NOW - 10 * STATUS_RETENTION_MS;
    swarm.insert(&order);
    acknowledge_all(&swarm);

    assert_eq!(prune(&swarm), 0);
    assert_eq!(remaining(&swarm), [1]);
}

#[test]
fn nothing_is_pruned_under_the_cap() {
    let swarm = swarm();
    bulk_hints(&swarm, 1, 50);
    acknowledge_all(&swarm);

    assert_eq!(prune(&swarm), 0);
    assert_eq!(remaining(&swarm).len(), 50);
}

#[test]
fn retention_keeps_pinned_rows_past_the_cap_until_they_stop_being_pinned() {
    let swarm = swarm();
    // seq 1: an unanswered question. seq 2: the result of a worker that is still
    // finishing. Both are the oldest rows, so a plain "oldest first" would take them.
    swarm.insert(&swarm.message(&swarm.a, &swarm.root, MessageKind::Question, "Which?", "q"));
    swarm.insert(&swarm.message(&swarm.a, &swarm.root, MessageKind::Result, "Done.", "r"));
    bulk_hints(&swarm, 3, RUN_MESSAGES_MAX + 2);
    acknowledge_all(&swarm);

    assert_eq!(prune(&swarm), 2, "the two oldest unpinned rows go");
    let kept = remaining(&swarm);
    assert_eq!(kept.len() as i64, RUN_MESSAGES_MAX);
    assert_eq!(
        kept[..3],
        [1, 2, 5],
        "the question and the live result stay"
    );

    // The worker has finished and the question is answered: neither is pinned now.
    let connection = swarm.store.lock_connection().unwrap();
    connection
        .execute(
            "UPDATE orchestration_workers SET state = 'completed' WHERE id = 'worker-a'",
            [],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE orchestration_messages SET resolved_at_ms = 1, resolution = 'answered'
             WHERE kind = 'question'",
            [],
        )
        .unwrap();
    drop(connection);
    bulk_hints(&swarm, RUN_MESSAGES_MAX + 3, RUN_MESSAGES_MAX + 4);
    acknowledge_all(&swarm);

    assert_eq!(prune(&swarm), 2);
    assert_eq!(
        remaining(&swarm)[..2],
        [5, 6],
        "the oldest rows are now the unpinned ones"
    );
}

#[test]
fn an_unread_message_is_never_pruned_even_over_the_cap() {
    let swarm = swarm();
    swarm.insert(&swarm.message(&swarm.b, &swarm.root, MessageKind::Directive, "go", "d"));
    bulk_hints(&swarm, 2, RUN_MESSAGES_MAX + 5);
    let connection = swarm.store.lock_connection().unwrap();
    acknowledge_through(&connection, &swarm.root.id, 2, NOW).unwrap();
    drop(connection);

    // Five rows are over the cap, but only two have been read.
    assert_eq!(prune(&swarm), 2);
    let kept = remaining(&swarm);
    assert_eq!(kept.len() as i64, RUN_MESSAGES_MAX + 3);
    assert_eq!(
        kept[0], 3,
        "everything the reader has not read is still there"
    );
}
