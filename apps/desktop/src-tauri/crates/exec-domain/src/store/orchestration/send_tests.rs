use rusqlite::params;

use super::message_fixture::NOW;
use super::send_fixture::{bound_swarm, outgoing};
use crate::orchestration::message::{Authority, MessageKind, Relation, Resolution};

#[test]
fn a_child_reports_to_its_parent_and_a_repeat_returns_the_first_receipt() {
    let swarm = bound_swarm();
    let status = outgoing("parent", MessageKind::Status, "k1");

    let first = swarm.say(&swarm.a, &status).unwrap();
    let again = swarm.say(&swarm.a, &status).unwrap();

    let message = &first.delivered[0].message;
    assert_eq!(
        (message.relation, message.authority),
        (Relation::Child, Authority::Advisory)
    );
    assert_eq!(
        (message.from_path.as_str(), message.to_path.as_str()),
        ("/root/a", "/root")
    );
    assert!(!first.delivered[0].replayed && again.delivered[0].replayed);
    assert_eq!(again.delivered[0].message.message_id, message.message_id);
    assert_eq!(first.recipients(), [swarm.root.id.as_str()]);
    assert!(again.recipients().is_empty(), "a repeat wakes nobody");
    assert_eq!(
        swarm.count("SELECT COUNT(*) FROM orchestration_messages"),
        1
    );
}

#[test]
fn a_parent_orders_a_child_by_name_or_path_and_a_broadcast_reaches_each_child() {
    let swarm = bound_swarm();
    let by_name = swarm
        .say(&swarm.root, &outgoing("a", MessageKind::Directive, "d1"))
        .unwrap();
    let by_path = swarm
        .say(
            &swarm.root,
            &outgoing("/root/a", MessageKind::Directive, "d1"),
        )
        .unwrap();
    assert_eq!(by_name.delivered[0].message.authority, Authority::Directive);
    assert!(
        by_path.delivered[0].replayed,
        "the same send, however it names the child"
    );

    let all = swarm
        .say(&swarm.root, &outgoing("children", MessageKind::Hint, "h1"))
        .unwrap();
    let to: Vec<&str> = all
        .delivered
        .iter()
        .map(|d| d.message.to_path.as_str())
        .collect();
    assert_eq!(to, ["/root/a", "/root/b"]);
}

#[test]
fn nobody_outside_the_hub_and_spoke_can_be_reached() {
    let swarm = bound_swarm();
    let hint = |to: &str| outgoing(to, MessageKind::Hint, "h");
    assert_eq!(
        swarm.code(&swarm.a, &hint("b")),
        "invalid_recipient",
        "a bare name is a child of the sender"
    );
    assert_eq!(swarm.code(&swarm.a, &hint("/root/b")), "not_related");
    assert_eq!(swarm.code(&swarm.leaf, &hint("/root")), "not_related");
    assert_eq!(
        swarm.code(&swarm.root, &hint("/root/a/leaf")),
        "invalid_recipient"
    );
    assert_eq!(swarm.code(&swarm.a, &hint("/root/a")), "invalid_recipient");
    assert_eq!(
        swarm.code(&swarm.a, &hint("/root/ghost")),
        "invalid_recipient"
    );
    assert_eq!(
        swarm.code(&swarm.a, &hint("Not a path")),
        "invalid_recipient"
    );
    assert_eq!(swarm.code(&swarm.root, &hint("parent")), "no_parent");
    assert_eq!(
        swarm.code(&swarm.leaf, &outgoing("children", MessageKind::Hint, "h")),
        "invalid_recipient"
    );
    assert_eq!(
        swarm.count("SELECT COUNT(*) FROM orchestration_messages"),
        0
    );
}

#[test]
fn a_refused_broadcast_stores_nothing_for_anyone() {
    let swarm = bound_swarm();
    swarm.exec(
        "UPDATE orchestration_workers SET state = 'stopped' WHERE id = ?1",
        params![swarm.b.id],
    );
    let both = swarm
        .say(&swarm.root, &outgoing("children", MessageKind::Hint, "h"))
        .unwrap();
    assert_eq!(
        both.delivered.len(),
        1,
        "a closed child is not addressed by a broadcast"
    );

    let direct = outgoing("b", MessageKind::Directive, "d");
    assert_eq!(swarm.code(&swarm.root, &direct), "recipient_closed");
    swarm.exec(
        "UPDATE orchestration_workers SET state = 'active' WHERE id = ?1",
        params![swarm.b.id],
    );
    swarm.exec(
        "UPDATE orchestration_workers SET turn_phase = 'settling' WHERE id = ?1",
        params![swarm.a.id],
    );
    assert_eq!(
        swarm.code(&swarm.root, &outgoing("a", MessageKind::Hint, "h2")),
        "recipient_closed"
    );
}

#[test]
fn a_question_is_answered_once_and_only_by_its_addressee() {
    let swarm = bound_swarm();
    let asked = swarm
        .say(&swarm.a, &outgoing("parent", MessageKind::Question, "q1"))
        .unwrap();
    let question = asked.delivered[0].message.message_id.clone();
    let answer = |re: &str, key: &str| {
        let mut message = outgoing("a", MessageKind::Answer, key);
        message.re = Some(re.to_string());
        message
    };

    assert_eq!(
        swarm.code(&swarm.root, &answer("msg_missing", "a0")),
        "invalid_arguments"
    );
    let sent = swarm.say(&swarm.root, &answer(&question, "a1")).unwrap();
    assert_eq!(sent.delivered[0].message.authority, Authority::Directive);
    assert_eq!(
        swarm.code(&swarm.root, &answer(&question, "a2")),
        "already_answered"
    );
    let stored: (Option<i64>, Option<String>) = swarm
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT resolved_at_ms, resolution FROM orchestration_messages WHERE message_id = ?1",
            params![question],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        stored,
        (Some(NOW), Some(Resolution::Answered.as_str().to_string()))
    );
    // A question asked of someone else cannot be answered by this agent.
    let to_a = swarm
        .say(
            &swarm.leaf,
            &outgoing("parent", MessageKind::Question, "q2"),
        )
        .unwrap();
    let mut wrong = outgoing("/root/a/leaf", MessageKind::Answer, "a3");
    wrong.re = Some(to_a.delivered[0].message.message_id.clone());
    assert_eq!(
        swarm.code(&swarm.b, &wrong),
        "invalid_arguments",
        "it was not asked of b"
    );
    assert_eq!(swarm.code(&swarm.root, &wrong), "invalid_arguments");
}

#[test]
fn an_answer_to_an_execs_own_question_needs_a_person() {
    let swarm = bound_swarm();
    swarm.exec(
        "INSERT INTO orchestration_messages(
           message_id,run_id,run_seq,from_kind,from_path,to_worker_id,to_path,relation,kind,
           authority,text,artifacts_json,idempotency_key,about_worker_id,created_at_ms)
         VALUES('msg_sys',?1,1,'system','system',?2,'/root','system','question','advisory',
                'Allow?','[]','sys',?3,1)",
        params![swarm.run_id, swarm.root.id, swarm.a.id],
    );
    swarm.exec(
        "UPDATE runs SET message_seq = 1 WHERE id = ?1",
        params![swarm.run_id],
    );
    let mut answer = outgoing("a", MessageKind::Answer, "a1");
    answer.re = Some("msg_sys".into());
    assert_eq!(swarm.code(&swarm.root, &answer), "person_only");
}

#[test]
fn rates_are_bounded_per_pair_and_interrupts_per_target() {
    let swarm = bound_swarm();
    for n in 0..6 {
        swarm
            .say(
                &swarm.a,
                &outgoing("parent", MessageKind::Hint, &format!("h{n}")),
            )
            .unwrap();
    }
    assert_eq!(
        swarm.code(&swarm.a, &outgoing("parent", MessageKind::Hint, "h6")),
        "rate_limited"
    );
    // A minute later the window has passed.
    let later = swarm.say_at(
        &swarm.a,
        &outgoing("parent", MessageKind::Hint, "h7"),
        None,
        NOW + 61_000,
    );
    assert!(later.is_ok());

    let interrupt = |key: &str| {
        let mut message = outgoing("b", MessageKind::Directive, key);
        message.interrupt = true;
        message
    };
    for n in 0..3 {
        swarm
            .say(&swarm.root, &interrupt(&format!("i{n}")))
            .unwrap();
    }
    let refused = swarm.say(&swarm.root, &interrupt("i3")).unwrap_err();
    assert_eq!((refused.code, refused.retryable), ("rate_limited", true));
}

#[test]
fn a_typed_message_to_a_terminal_agent_is_short() {
    let swarm = bound_swarm();
    swarm.exec(
        "UPDATE orchestration_worker_attempts SET interface_mode = 'terminal' WHERE worker_id = ?1",
        params![swarm.b.id],
    );
    let mut long = outgoing("b", MessageKind::Directive, "d1");
    long.text = "x".repeat(1001);
    assert_eq!(swarm.code(&swarm.root, &long), "too_long_for_terminal");
    long.text = "x".repeat(1000);
    assert!(swarm.say(&swarm.root, &long).is_ok());
    let mut hint = outgoing("b", MessageKind::Hint, "h1");
    hint.text = "x".repeat(2000);
    assert!(
        swarm.say(&swarm.root, &hint).is_ok(),
        "only typed kinds are bounded"
    );
}

#[test]
fn an_unknown_conversation_is_not_an_agent() {
    let swarm = bound_swarm();
    let mut guard = swarm.store.lock_connection().unwrap();
    let refused = super::send(
        &guard.transaction().unwrap(),
        "conversation-none",
        &outgoing("parent", MessageKind::Hint, "h"),
        None,
        NOW,
    )
    .unwrap_err();
    assert_eq!(refused.code, "not_found");
}
