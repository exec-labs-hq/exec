//! The message ledger: sequence, replay, coalescing, and table checks.

use rusqlite::params;

use super::message_fixture::{swarm, Swarm, NOW};
use super::{message_by_id, messages_after, InsertOutcome};
use crate::orchestration::message::{MessageKind, Relation, SystemEvent};

#[test]
fn messages_run_seq_is_gap_free_per_run() {
    let swarm = swarm();
    let seqs: Vec<i64> = (0..5)
        .map(|index| {
            let key = format!("key-{index}");
            swarm
                .insert(&swarm.message(&swarm.a, &swarm.root, MessageKind::Hint, "hello", &key))
                .run_seq
        })
        .collect();
    assert_eq!(seqs, [1, 2, 3, 4, 5]);
    assert_eq!(
        swarm.count("SELECT message_seq FROM runs"),
        5,
        "the Run counter is the last sequence handed out"
    );
}

#[test]
fn messages_replay_returns_the_original_row() {
    let swarm = swarm();
    let new = swarm.message(
        &swarm.a,
        &swarm.root,
        MessageKind::Question,
        "Which one?",
        "ask-1",
    );
    let first = swarm.insert(&new);

    let again = swarm.send(&new);

    assert_eq!(again, InsertOutcome::Replayed(first.clone()));
    assert_eq!(
        swarm.count("SELECT COUNT(*) FROM orchestration_messages"),
        1
    );
    assert_eq!(swarm.count("SELECT message_seq FROM runs"), 1);
    let other_recipient = swarm.send(&swarm.message(
        &swarm.a,
        &swarm.leaf,
        MessageKind::Question,
        "Which one?",
        "ask-1",
    ));
    assert!(matches!(other_recipient, InsertOutcome::Inserted(_)));
}

#[test]
fn a_stored_message_reads_back_exactly_as_it_was_written() {
    let swarm = swarm();
    let mut new = swarm.message(&swarm.a, &swarm.root, MessageKind::Result, "Done.", "done");
    new.metrics_json = Some(r#"{"p95_ms":12}"#);
    new.artifacts_json = r#"["report.md"]"#;
    let stored = swarm.insert(&new);

    assert_eq!(
        message_by_id(&swarm.store.lock_connection().unwrap(), &stored.message_id).unwrap(),
        Some(stored.clone())
    );
    assert_eq!(
        (
            stored.run_seq,
            stored.relation,
            stored.kind,
            stored.text.as_str()
        ),
        (1, Relation::Child, MessageKind::Result, "Done.")
    );
    assert_eq!(stored.metrics_json.as_deref(), Some(r#"{"p95_ms":12}"#));
    assert_eq!(stored.from_worker_id.as_deref(), Some("worker-a"));
    assert_eq!(stored.created_at_ms, NOW);
    let page = messages_after(
        &swarm.store.lock_connection().unwrap(),
        &swarm.root.id,
        0,
        12,
    )
    .unwrap();
    assert_eq!(page, [stored]);
}

fn raw_insert(
    swarm: &Swarm,
    relation: &str,
    kind: &str,
    outcome: Option<&str>,
    interrupt: i64,
    event: Option<&str>,
) -> rusqlite::Result<usize> {
    let source = (kind == "result").then_some("reported");
    swarm.store.lock_connection().unwrap().execute(
        "INSERT INTO orchestration_messages(
           message_id,run_id,run_seq,from_kind,from_path,to_worker_id,to_path,relation,kind,
           authority,interrupt,outcome,result_source,event,text,idempotency_key,created_at_ms)
         VALUES('raw',?1,1,'agent','/root/a',?2,'/root',?3,?4,'advisory',?5,?6,?7,?8,'x','k',1)",
        params![
            swarm.run_id,
            swarm.root.id,
            relation,
            kind,
            interrupt,
            outcome,
            source,
            event
        ],
    )
}

#[test]
fn messages_kind_result_requires_outcome() {
    let swarm = swarm();
    assert!(raw_insert(&swarm, "child", "result", None, 0, None).is_err());
    assert!(raw_insert(&swarm, "child", "status", Some("ok"), 0, None).is_err());
    raw_insert(&swarm, "child", "result", Some("ok"), 0, None).unwrap();
}

#[test]
fn interrupt_only_on_directive() {
    let swarm = swarm();
    assert!(raw_insert(&swarm, "parent", "hint", None, 1, None).is_err());
    raw_insert(&swarm, "parent", "directive", None, 1, None).unwrap();
}

#[test]
fn the_table_refuses_a_sibling_relation_and_an_event_from_an_agent() {
    let swarm = swarm();
    assert!(raw_insert(&swarm, "sibling", "hint", None, 0, None).is_err());
    assert!(raw_insert(&swarm, "child", "status", None, 0, Some("started")).is_err());
}

#[test]
fn status_coalesces_to_the_newest_unread_from_one_sender() {
    let swarm = swarm();
    let status = |from, key, text| swarm.message(from, &swarm.root, MessageKind::Status, text, key);
    swarm.insert(&status(&swarm.a, "s1", "step one"));
    swarm.insert(&status(&swarm.b, "s2", "b is working"));
    let newest = swarm.insert(&status(&swarm.a, "s3", "step two"));

    let texts: Vec<String> = messages_after(
        &swarm.store.lock_connection().unwrap(),
        &swarm.root.id,
        0,
        12,
    )
    .unwrap()
    .into_iter()
    .map(|row| row.text)
    .collect();
    assert_eq!(texts, ["b is working", "step two"]);
    assert_eq!(
        newest.run_seq, 3,
        "the replaced status still used its number"
    );
}

#[test]
fn a_status_a_person_has_read_is_not_replaced() {
    let swarm = swarm();
    let status = |key, text| swarm.message(&swarm.a, &swarm.root, MessageKind::Status, text, key);
    let first = swarm.insert(&status("s1", "step one"));
    super::acknowledge_through(
        &swarm.store.lock_connection().unwrap(),
        &swarm.root.id,
        first.run_seq,
        NOW,
    )
    .unwrap();

    swarm.insert(&status("s2", "step two"));

    assert_eq!(
        swarm.count("SELECT COUNT(*) FROM orchestration_messages WHERE kind='status'"),
        2
    );
}

#[test]
fn system_status_events_are_never_coalesced_away() {
    let swarm = swarm();
    swarm.system_status(SystemEvent::Started, "e1");
    swarm.system_status(SystemEvent::Settled, "e2");
    swarm.insert(&swarm.message(&swarm.a, &swarm.root, MessageKind::Status, "later", "s1"));

    assert_eq!(
        swarm.count("SELECT COUNT(*) FROM orchestration_messages WHERE event IS NOT NULL"),
        2
    );
}
