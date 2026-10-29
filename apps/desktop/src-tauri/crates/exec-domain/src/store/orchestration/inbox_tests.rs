//! The inbox cursor: acknowledge, replay, page, and count.

use super::message_fixture::{swarm, Swarm, NOW};
use super::{acked_through, acknowledge_through, pinned_unread_count, read_inbox, unread_count};
use crate::orchestration::message::MessageKind;

fn tell_root(swarm: &Swarm, kind: MessageKind, count: usize) {
    for index in 0..count {
        let key = format!("{kind:?}-{index}");
        swarm.insert(&swarm.message(&swarm.a, &swarm.root, kind, "fyi", &key));
    }
}

fn read(swarm: &Swarm, since: i64, limit: i64) -> super::InboxPage {
    let connection = swarm.store.lock_connection().unwrap();
    read_inbox(&connection, &swarm.root.id, since, limit, NOW).unwrap()
}

fn acked(swarm: &Swarm) -> i64 {
    acked_through(&swarm.store.lock_connection().unwrap(), &swarm.root.id).unwrap()
}

#[test]
fn inbox_cursor_acknowledges_through_seq() {
    let swarm = swarm();
    tell_root(&swarm, MessageKind::Hint, 5);

    let first = read(&swarm, 0, 2);
    assert_eq!(
        first.entries.iter().map(|e| e.run_seq).collect::<Vec<_>>(),
        [1, 2]
    );
    assert_eq!((first.cursor, first.has_more, first.unread), (2, true, 5));
    assert_eq!(
        acked(&swarm),
        0,
        "reading from the start acknowledges nothing"
    );

    let second = read(&swarm, first.cursor, 2);
    assert_eq!(
        second.entries.iter().map(|e| e.run_seq).collect::<Vec<_>>(),
        [3, 4]
    );
    assert_eq!(
        (second.cursor, second.has_more, second.unread),
        (4, true, 3)
    );
    assert_eq!(
        acked(&swarm),
        2,
        "passing the cursor acknowledges everything up to it"
    );

    let last = read(&swarm, second.cursor, 2);
    assert_eq!(
        last.entries.iter().map(|e| e.run_seq).collect::<Vec<_>>(),
        [5]
    );
    assert_eq!((last.cursor, last.has_more, last.unread), (5, false, 1));

    let empty = read(&swarm, last.cursor, 2);
    assert!(empty.entries.is_empty());
    assert_eq!((empty.cursor, empty.unread), (5, 0));
}

#[test]
fn a_lost_result_replays_the_same_entries() {
    let swarm = swarm();
    tell_root(&swarm, MessageKind::Hint, 3);
    let first = read(&swarm, 0, 12);
    let after = read(&swarm, first.cursor, 12);

    let repeated_first = read(&swarm, 0, 12);
    let repeated_after = read(&swarm, first.cursor, 12);

    // The entries and the cursor are a function of what the caller passed. The
    // unread count is not: it reports the state now, which the first reads advanced.
    assert_eq!(repeated_first.entries, first.entries);
    assert_eq!(repeated_first.cursor, first.cursor);
    assert_eq!(repeated_after.entries, after.entries);
    assert_eq!(repeated_after.cursor, after.cursor);
    assert_eq!((first.unread, repeated_first.unread), (3, 0));
}

#[test]
fn the_cursor_only_moves_forward_and_never_past_the_newest_message() {
    let swarm = swarm();
    tell_root(&swarm, MessageKind::Hint, 3);
    let connection = swarm.store.lock_connection().unwrap();

    assert_eq!(
        acknowledge_through(&connection, &swarm.root.id, 2, NOW).unwrap(),
        2
    );
    assert_eq!(
        acknowledge_through(&connection, &swarm.root.id, 1, NOW).unwrap(),
        2,
        "never back"
    );
    assert_eq!(
        acknowledge_through(&connection, &swarm.root.id, -9, NOW).unwrap(),
        2
    );
    assert_eq!(
        acknowledge_through(&connection, &swarm.root.id, 1_000, NOW).unwrap(),
        3,
        "an agent cannot pre-acknowledge a message that does not exist yet"
    );
    drop(connection);

    tell_root(&swarm, MessageKind::Directive, 1);
    assert_eq!(
        unread_count(&swarm.store.lock_connection().unwrap(), &swarm.root.id).unwrap(),
        1
    );
}

#[test]
fn a_cursor_beyond_the_newest_message_reads_from_the_newest() {
    let swarm = swarm();
    tell_root(&swarm, MessageKind::Hint, 2);

    let page = read(&swarm, 99, 12);

    assert!(page.entries.is_empty());
    assert_eq!((page.cursor, page.unread), (2, 0));
}

#[test]
fn unread_counts_are_per_recipient_and_pinned_counts_only_control_and_results() {
    let swarm = swarm();
    tell_root(&swarm, MessageKind::Hint, 2);
    tell_root(&swarm, MessageKind::Status, 1);
    tell_root(&swarm, MessageKind::Question, 1);
    tell_root(&swarm, MessageKind::Result, 1);
    swarm.insert(&swarm.message(&swarm.leaf, &swarm.a, MessageKind::Hint, "to a", "to-a"));
    let connection = swarm.store.lock_connection().unwrap();

    assert_eq!(unread_count(&connection, &swarm.root.id).unwrap(), 5);
    assert_eq!(unread_count(&connection, &swarm.a.id).unwrap(), 1);
    assert_eq!(unread_count(&connection, &swarm.b.id).unwrap(), 0);
    assert_eq!(pinned_unread_count(&connection, &swarm.root.id).unwrap(), 2);

    acknowledge_through(&connection, &swarm.root.id, 5, NOW).unwrap();
    assert_eq!(unread_count(&connection, &swarm.root.id).unwrap(), 0);
    assert_eq!(pinned_unread_count(&connection, &swarm.root.id).unwrap(), 0);
}
