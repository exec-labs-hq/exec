use super::console_messages::{MessagesQuery, PersonSend};
use super::message_fixture::NOW;
use super::send_fixture::{bound_swarm, outgoing};
use crate::orchestration::message::{Authority, MessageKind, Relation, Resolution, SenderKind};

fn person(to: &str, kind: MessageKind, key: &str, re: Option<&str>) -> PersonSend {
    PersonSend {
        run_id: "set-by-test".into(),
        to: to.into(),
        kind,
        text: format!("{kind:?} {key}"),
        re: re.map(str::to_string),
        interrupt: false,
        key: key.into(),
    }
}

fn query(run_id: &str) -> MessagesQuery<'_> {
    MessagesQuery {
        run_id,
        worker_id: None,
        questions_only: false,
        after_seq: 0,
        limit: 50,
    }
}

#[test]
fn user_message_is_stamped_user_directive() {
    let swarm = bound_swarm();
    let mut send = person("/root/a", MessageKind::Directive, "u1", None);
    send.run_id = swarm.run_id.clone();
    send.interrupt = true;

    let first = swarm
        .store
        .orchestration_person_send("user-1", &send, NOW)
        .unwrap();
    let again = swarm
        .store
        .orchestration_person_send("user-1", &send, NOW + 1)
        .unwrap();

    let message = &first.message;
    assert_eq!(message.from_kind, SenderKind::User);
    assert_eq!(message.relation, Relation::User);
    assert_eq!(message.authority, Authority::Directive);
    assert!(message.interrupt && message.from_worker_id.is_none());
    assert!(!first.replayed && again.replayed);
    assert_eq!(again.message.message_id, message.message_id);
}

#[test]
fn a_person_cannot_send_into_a_run_they_do_not_own_or_a_status() {
    let swarm = bound_swarm();
    let mut send = person("/root/a", MessageKind::Directive, "u1", None);
    send.run_id = swarm.run_id.clone();
    assert_eq!(
        swarm
            .store
            .orchestration_person_send("user-2", &send, NOW)
            .unwrap_err()
            .code,
        "not_found"
    );
    assert!(swarm
        .store
        .orchestration_messages_list("user-2", &query(&swarm.run_id))
        .is_err());
    send.kind = MessageKind::Status;
    assert_eq!(
        swarm
            .store
            .orchestration_person_send("user-1", &send, NOW)
            .unwrap_err()
            .code,
        "not_allowed_kind"
    );
}

#[test]
fn first_answer_wins_for_a_question_answered_by_parent_and_person() {
    let swarm = bound_swarm();
    let asked = swarm
        .say(&swarm.a, &outgoing("parent", MessageKind::Question, "q1"))
        .unwrap();
    let question = asked.delivered[0].message.message_id.clone();

    let mut answer = person("/root/a", MessageKind::Answer, "p1", Some(&question));
    answer.run_id = swarm.run_id.clone();
    swarm
        .store
        .orchestration_person_send("user-1", &answer, NOW)
        .unwrap();

    let mut parent_answer = outgoing("a", MessageKind::Answer, "p2");
    parent_answer.re = Some(question.clone());
    assert_eq!(swarm.code(&swarm.root, &parent_answer), "already_answered");
    let mut late = answer.clone();
    late.key = "p3".into();
    assert_eq!(
        swarm
            .store
            .orchestration_person_send("user-1", &late, NOW)
            .unwrap_err()
            .code,
        "already_answered"
    );
    let stored = swarm.count("SELECT COUNT(*) FROM orchestration_messages WHERE kind = 'answer'");
    assert_eq!(stored, 1);
    let page = swarm
        .store
        .orchestration_messages_list("user-1", &query(&swarm.run_id))
        .unwrap();
    let asked = &page.messages[0];
    assert_eq!(asked.resolution, Some(Resolution::Answered.as_str()));
    assert_eq!(asked.prompt_kind, Some("composer"));
}

#[test]
fn the_list_filters_by_worker_and_questions_and_pages_by_sequence() {
    let swarm = bound_swarm();
    swarm
        .say(&swarm.a, &outgoing("parent", MessageKind::Question, "q1"))
        .unwrap();
    swarm
        .say(&swarm.b, &outgoing("parent", MessageKind::Status, "s1"))
        .unwrap();
    let store = &swarm.store;

    let mut only_a = query(&swarm.run_id);
    only_a.worker_id = Some(&swarm.a.id);
    assert_eq!(
        store
            .orchestration_messages_list("user-1", &only_a)
            .unwrap()
            .messages
            .len(),
        1
    );
    let mut questions = query(&swarm.run_id);
    questions.questions_only = true;
    assert_eq!(
        store
            .orchestration_messages_list("user-1", &questions)
            .unwrap()
            .messages
            .len(),
        1
    );
    let mut first_page = query(&swarm.run_id);
    first_page.limit = 1;
    let page = store
        .orchestration_messages_list("user-1", &first_page)
        .unwrap();
    assert!(page.has_more);
    let mut next = query(&swarm.run_id);
    next.after_seq = page.messages[0].run_seq;
    let rest = store.orchestration_messages_list("user-1", &next).unwrap();
    assert_eq!((rest.messages.len(), rest.has_more), (1, false));
}

#[test]
fn an_earlier_saved_report_cannot_hide_a_later_open_worker_question() {
    let swarm = bound_swarm();
    let mut result = outgoing("parent", MessageKind::Result, "audit");
    result.text = "Audit evidence. ".repeat(crate::orchestration::report::INLINE_CHARS);
    let report = swarm.say(&swarm.leaf, &result).unwrap();
    assert!(report.delivered[0].message.report_id.is_some());
    let asked = swarm
        .say(
            &swarm.b,
            &outgoing("parent", MessageKind::Question, "refund"),
        )
        .unwrap();
    let question = &asked.delivered[0].message;

    // useOpenQuestions reads every kind so answers can close loaded questions.
    let page = swarm
        .store
        .orchestration_messages_list("user-1", &query(&swarm.run_id))
        .expect("a saved report must not make the owned question page unreadable");
    let visible = page
        .messages
        .iter()
        .find(|message| message.message_id == question.message_id)
        .expect("the later worker question remains visible");
    assert_eq!(visible.from_worker_id.as_deref(), Some(swarm.b.id.as_str()));
    assert_eq!(visible.kind, "question");
    assert_eq!(visible.prompt_kind, Some("composer"));
    assert_eq!(visible.resolved_at_ms, None);
    assert!(!page.has_more);
}

#[test]
fn console_message_delivery_timestamp_is_independent_of_the_report_reference() {
    let swarm = bound_swarm();
    let receipt = swarm
        .say(&swarm.a, &outgoing("parent", MessageKind::Question, "q1"))
        .unwrap();
    let id = &receipt.delivered[0].message.message_id;
    swarm.exec(
        "UPDATE orchestration_messages SET delivered_at_ms=?1 WHERE message_id=?2",
        rusqlite::params![NOW + 5, id],
    );
    let page = swarm
        .store
        .orchestration_messages_list("user-1", &query(&swarm.run_id))
        .unwrap();
    assert_eq!(page.messages[0].delivered_at_ms, Some(NOW + 5));
}
