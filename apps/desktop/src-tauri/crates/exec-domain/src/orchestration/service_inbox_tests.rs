//! The inbox as a cursor, the audit stream of a subtree, and a cursor that fell behind.

use super::message::MessageKind;
use super::service_delegate_fixture::{delegation, Delegation, ROOT_CONVERSATION};
use crate::store::orchestration::{Status, StatusQuery};

const NOW: i64 = 1_700_000_000_000;

fn ask(d: &Delegation, conversation: &str, query: StatusQuery) -> Status {
    d.service
        .status(
            conversation,
            &StatusQuery {
                roster: true,
                ..query
            },
            NOW,
        )
        .unwrap()
}

#[test]
fn the_inbox_is_a_cursor_and_repeating_it_returns_the_same_entries() {
    let d = delegation();
    d.say("worker-a", "parent", MessageKind::Hint, "h1", None)
        .unwrap_or_else(|_| panic!());
    d.say("worker-b", "parent", MessageKind::Hint, "h2", None)
        .unwrap();

    let query = |since| StatusQuery {
        inbox: true,
        since,
        ..StatusQuery::default()
    };
    let first = ask(&d, ROOT_CONVERSATION, query(None));
    let inbox = first.inbox.as_ref().unwrap();
    assert_eq!(inbox.entries.len(), 2);
    assert_eq!(inbox.unread, 2);
    let sender = &inbox.entries[0].from;
    assert_eq!(
        (
            sender.path.as_deref(),
            sender.role.as_deref(),
            sender.title.as_deref()
        ),
        (Some("/root/a"), Some("Investigator"), Some("Child")),
        "who sent it comes from the ledger"
    );

    let again = ask(&d, ROOT_CONVERSATION, query(None));
    assert_eq!(
        again.inbox.as_ref().unwrap().entries.len(),
        2,
        "nothing was acknowledged yet"
    );
    let seen = ask(&d, ROOT_CONVERSATION, query(Some(first.cursor)));
    assert!(seen.inbox.as_ref().unwrap().entries.is_empty());
    assert_eq!(
        seen.inbox.as_ref().unwrap().unread,
        0,
        "passing the cursor acknowledges up to it"
    );
    assert_eq!(seen.me.unread, 0);
}

#[test]
fn a_parent_reads_the_audit_stream_of_its_subtree_without_acknowledging_anything() {
    let d = delegation();
    d.say("worker-leaf", "parent", MessageKind::Hint, "h1", None)
        .unwrap_or_else(|_| panic!());
    d.say("worker-b", "parent", MessageKind::Hint, "h2", None)
        .unwrap();

    let query = StatusQuery {
        messages: true,
        ..StatusQuery::default()
    };
    let from_a = ask(&d, "conv-worker-a", query.clone());
    let paths: Vec<_> = from_a
        .messages
        .as_ref()
        .unwrap()
        .entries
        .iter()
        .map(|m| (m.from.path.clone().unwrap(), m.to_path.clone()))
        .collect();
    assert_eq!(
        paths,
        [("/root/a/leaf".to_string(), "/root/a".to_string())],
        "only a's own subtree, not b's traffic"
    );

    let from_root = ask(&d, ROOT_CONVERSATION, query);
    assert_eq!(from_root.messages.as_ref().unwrap().entries.len(), 2);
    assert_eq!(
        from_root.me.unread, 1,
        "reading the stream acknowledged nothing"
    );
}

#[test]
fn a_cursor_older_than_the_oldest_kept_message_is_told_where_to_start() {
    let d = delegation();
    d.say("worker-b", "parent", MessageKind::Hint, "h2", None)
        .unwrap();
    d.swarm
        .store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET message_seq = message_seq + 100", [])
        .unwrap();
    d.swarm
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_messages SET run_seq = run_seq + 100",
            [],
        )
        .unwrap();
    let truncated = d.service.status(
        ROOT_CONVERSATION,
        &StatusQuery {
            inbox: true,
            since: Some(5),
            ..StatusQuery::default()
        },
        NOW,
    );
    let refusal = truncated.unwrap_err();
    assert_eq!(refusal.code, "history_truncated");
    assert!(refusal.details["firstSeq"].as_i64().unwrap() > 5);
    assert!(d
        .service
        .status(
            ROOT_CONVERSATION,
            &StatusQuery {
                inbox: true,
                since: Some(0),
                ..StatusQuery::default()
            },
            NOW
        )
        .is_ok());
}
