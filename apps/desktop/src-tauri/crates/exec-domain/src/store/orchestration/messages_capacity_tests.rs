//! The inbox bounds: status gives way, orders and results never do.

use super::message_fixture::{swarm, Swarm};
use super::{InsertOutcome, Sender};
use crate::orchestration::delegation_policy::{INBOX_SOFT_UNREAD_MAX, INBOX_UNREAD_MAX};
use crate::orchestration::message::{MessageKind, SystemEvent};

/// `count` unread hints to the root, each from its own sender so none coalesces.
fn fill_with_hints(swarm: &Swarm, count: i64) {
    for index in 0..count {
        let (path, key) = (format!("/root/sender{index}"), format!("hint-{index}"));
        let mut new = swarm.message(&swarm.a, &swarm.root, MessageKind::Hint, "fyi", &key);
        new.from = Sender {
            path: &path,
            ..new.from
        };
        swarm.insert(&new);
    }
}

/// `count` unread statuses to the root, each from its own sender.
fn fill_with_statuses(swarm: &Swarm, count: i64) {
    for index in 0..count {
        let (path, key) = (format!("/root/sender{index}"), format!("status-{index}"));
        let mut new = swarm.message(&swarm.a, &swarm.root, MessageKind::Status, "ok", &key);
        new.from = Sender {
            path: &path,
            ..new.from
        };
        swarm.insert(&new);
    }
}

fn unread_of(swarm: &Swarm, kind: &str) -> i64 {
    swarm.count(&format!(
        "SELECT COUNT(*) FROM orchestration_messages WHERE kind='{kind}'"
    ))
}

fn order(swarm: &Swarm, key: &str) -> InsertOutcome {
    swarm.send(&swarm.message(&swarm.b, &swarm.root, MessageKind::Directive, "go", key))
}

/// `count` unread orders to the root, each of which must be accepted.
fn send_orders(swarm: &Swarm, count: i64, prefix: &str) {
    for index in 0..count {
        let outcome = order(swarm, &format!("{prefix}-{index}"));
        assert!(matches!(outcome, InsertOutcome::Inserted(_)), "{outcome:?}");
    }
}

#[test]
fn inbox_bound_drops_status_but_never_directive_question_answer_result() {
    let swarm = swarm();
    fill_with_statuses(&swarm, INBOX_SOFT_UNREAD_MAX);
    send_orders(&swarm, INBOX_UNREAD_MAX - INBOX_SOFT_UNREAD_MAX, "fits");
    assert_eq!(unread_of(&swarm, "status"), INBOX_SOFT_UNREAD_MAX);

    // Full: each control message makes room by dropping the oldest status.
    send_orders(&swarm, INBOX_SOFT_UNREAD_MAX, "evicts");
    assert_eq!(unread_of(&swarm, "status"), 0);
    assert_eq!(unread_of(&swarm, "directive"), INBOX_UNREAD_MAX);

    // No status is left to drop, so the next one is refused and nothing was lost.
    for kind in [
        MessageKind::Directive,
        MessageKind::Question,
        MessageKind::Answer,
    ] {
        let refused = swarm.send(&swarm.message(&swarm.b, &swarm.root, kind, "x", "over"));
        assert_eq!(refused, InsertOutcome::InboxFull, "{kind:?}");
    }
    assert_eq!(unread_of(&swarm, "directive"), INBOX_UNREAD_MAX);
}

#[test]
fn a_result_and_a_system_message_are_never_refused_for_capacity() {
    let swarm = swarm();
    send_orders(&swarm, INBOX_UNREAD_MAX, "d");
    assert_eq!(order(&swarm, "one-too-many"), InsertOutcome::InboxFull);

    let result =
        swarm.send(&swarm.message(&swarm.a, &swarm.root, MessageKind::Result, "Done.", "r"));
    assert!(matches!(result, InsertOutcome::Inserted(_)));
    assert!(matches!(
        swarm.system_status(SystemEvent::Settled, "e"),
        InsertOutcome::Inserted(_)
    ));
}

#[test]
fn the_soft_bound_leaves_room_for_control_messages() {
    let swarm = swarm();
    fill_with_hints(&swarm, INBOX_SOFT_UNREAD_MAX);

    // A hint is refused once the soft bound is reached, since no status can make room...
    let hint = swarm.send(&swarm.message(&swarm.b, &swarm.root, MessageKind::Hint, "no", "h"));
    assert_eq!(hint, InsertOutcome::InboxFull);
    // ...but the 50 slots above it are still open to an order.
    let directive =
        swarm.send(&swarm.message(&swarm.b, &swarm.root, MessageKind::Directive, "go", "d"));
    assert!(matches!(directive, InsertOutcome::Inserted(_)));
}

#[test]
fn a_status_that_replaces_its_senders_earlier_one_evicts_nobody_else() {
    let swarm = swarm();
    fill_with_statuses(&swarm, INBOX_SOFT_UNREAD_MAX);
    assert_eq!(unread_of(&swarm, "status"), INBOX_SOFT_UNREAD_MAX);

    // `/root/sender0` already has a status in a full inbox. Its next one takes
    // the same place, so no other sender loses theirs.
    let mut new = swarm.message(&swarm.a, &swarm.root, MessageKind::Status, "again", "again");
    new.from = Sender {
        path: "/root/sender0",
        ..new.from
    };
    assert!(matches!(swarm.send(&new), InsertOutcome::Inserted(_)));

    assert_eq!(unread_of(&swarm, "status"), INBOX_SOFT_UNREAD_MAX);
    let senders: i64 = swarm.count(
        "SELECT COUNT(DISTINCT from_path) FROM orchestration_messages WHERE kind = 'status'",
    );
    assert_eq!(senders, INBOX_SOFT_UNREAD_MAX, "every sender still has one");
}

#[test]
fn a_refusal_changes_nothing_in_the_ledger() {
    let swarm = swarm();
    fill_with_hints(&swarm, INBOX_SOFT_UNREAD_MAX);
    // The rows and the Run's sequence counter: a refusal consumes neither.
    let snapshot = || {
        (
            swarm.count("SELECT COUNT(*) FROM orchestration_messages"),
            swarm.count("SELECT message_seq FROM runs"),
        )
    };
    let before = snapshot();

    let refused = swarm.send(&swarm.message(&swarm.b, &swarm.root, MessageKind::Status, "no", "s"));

    assert_eq!(refused, InsertOutcome::InboxFull);
    assert_eq!(snapshot(), before);
}
