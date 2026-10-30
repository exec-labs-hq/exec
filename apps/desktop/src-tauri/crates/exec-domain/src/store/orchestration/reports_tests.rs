use super::*;
use crate::orchestration::delegation_policy::MESSAGE_MAX_CHARS;
use crate::orchestration::message::MessageKind;
use crate::orchestration::report::{INLINE_CHARS, READ_PAGE_CHARS, REPORT_MAX_CHARS};
use crate::store::orchestration::send_fixture::{bound_swarm, conversation_of, outgoing};

fn long_result(chars: usize) -> crate::orchestration::outgoing::Outgoing {
    let mut result = outgoing("parent", MessageKind::Result, "r1");
    result.text = (0..chars)
        .map(|i| char::from(b'a' + (i % 26) as u8))
        .collect();
    result
}

fn count(swarm: &crate::store::orchestration::message_fixture::Swarm, table: &str) -> i64 {
    swarm
        .store
        .lock_connection()
        .unwrap()
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

#[test]
fn a_result_a_message_can_carry_is_sent_as_it_is_and_kept_no_report() {
    let swarm = bound_swarm();
    let receipt = swarm.say(&swarm.leaf, &long_result(INLINE_CHARS)).unwrap();
    let message = &receipt.delivered[0].message;
    assert_eq!(message.text.chars().count(), INLINE_CHARS);
    assert_eq!(message.report_id, None);
    assert_eq!(count(&swarm, "orchestration_reports"), 0);
}

#[test]
fn a_result_over_what_a_dependent_reads_is_kept_whole_and_the_message_still_reads_in_full() {
    let swarm = bound_swarm();
    let sent = long_result(INLINE_CHARS + 500);
    let receipt = swarm.say(&swarm.leaf, &sent).unwrap();
    let message = &receipt.delivered[0].message;
    assert_eq!(
        message.text, sent.text,
        "it fits a message, so the parent reads all of it"
    );
    let id = message.report_id.clone().expect("a report was kept");
    let page = swarm
        .store
        .orchestration_report(&conversation_of(&swarm, &swarm.a), &id, 0)
        .unwrap();
    assert_eq!(
        (page.text, page.chars, page.next_offset),
        (sent.text, INLINE_CHARS + 500, None)
    );
}

#[test]
fn a_result_far_over_a_message_is_not_refused_it_is_kept_and_pointed_to() {
    let swarm = bound_swarm();
    let sent = long_result(MESSAGE_MAX_CHARS * 3);
    let receipt = swarm.say(&swarm.leaf, &sent).unwrap();
    let message = &receipt.delivered[0].message;
    let id = message.report_id.clone().unwrap();
    assert!(message.text.chars().count() <= MESSAGE_MAX_CHARS);
    assert!(message.text.starts_with(&sent.text[..200]));
    assert!(message.text.contains(&id) && message.text.contains("orchestration_report"));
    // The whole of it is there, page by page, and the pages add up to exactly what was sent.
    let reader = conversation_of(&swarm, &swarm.a);
    let (mut joined, mut at) = (String::new(), 0);
    loop {
        let page = swarm.store.orchestration_report(&reader, &id, at).unwrap();
        assert!(page.text.chars().count() <= READ_PAGE_CHARS);
        joined.push_str(&page.text);
        match page.next_offset {
            Some(next) => at = next,
            None => break,
        }
    }
    assert_eq!(joined, sent.text);
}

#[test]
fn a_repeated_send_returns_the_first_receipt_and_keeps_one_report() {
    let swarm = bound_swarm();
    let sent = long_result(MESSAGE_MAX_CHARS * 2);
    let first = swarm.say(&swarm.leaf, &sent).unwrap();
    let again = swarm.say(&swarm.leaf, &sent).unwrap();
    assert!(again.delivered[0].replayed);
    assert_eq!(
        again.delivered[0].message.report_id,
        first.delivered[0].message.report_id
    );
    assert_eq!(count(&swarm, "orchestration_reports"), 1);
    assert_eq!(count(&swarm, "orchestration_report_bodies"), 1);
}

#[test]
fn only_a_result_may_run_past_a_message_and_no_result_past_the_report_limit() {
    let swarm = bound_swarm();
    let mut question = outgoing("parent", MessageKind::Question, "q1");
    question.text = "q".repeat(MESSAGE_MAX_CHARS + 1);
    assert_eq!(swarm.code(&swarm.leaf, &question), "invalid_arguments");
    assert_eq!(
        swarm.code(&swarm.leaf, &long_result(REPORT_MAX_CHARS + 1)),
        "invalid_arguments"
    );
    assert_eq!(count(&swarm, "orchestration_reports"), 0);
    swarm
        .say(&swarm.leaf, &long_result(REPORT_MAX_CHARS))
        .unwrap();
}

#[test]
fn a_run_that_has_used_its_report_budget_refuses_the_next_result_and_stores_nothing_of_it() {
    let swarm = bound_swarm();
    swarm.exec(
        "INSERT INTO orchestration_reports(id,run_id,author_path,chars,bytes,sha256,created_at_ms)
         VALUES('rpt_full0001',?1,'/root',60000,?2,?3,1)",
        params![
            swarm.run_id,
            crate::orchestration::report::RUN_REPORT_BYTES_MAX - 10,
            "a".repeat(64)
        ],
    );
    let refused = swarm
        .say(&swarm.leaf, &long_result(MESSAGE_MAX_CHARS * 2))
        .unwrap_err();
    assert_eq!(refused.code, "invalid_arguments");
    assert_eq!(
        count(&swarm, "orchestration_reports"),
        1,
        "only the seeded one"
    );
    let messages = count(&swarm, "orchestration_messages");
    swarm.say(&swarm.leaf, &long_result(100)).unwrap();
    assert_eq!(
        count(&swarm, "orchestration_messages"),
        messages + 1,
        "a short result still goes"
    );
}

#[test]
fn a_report_is_readable_only_inside_its_own_run_and_every_miss_looks_the_same() {
    let swarm = bound_swarm();
    let id = swarm
        .say(&swarm.leaf, &long_result(MESSAGE_MAX_CHARS * 2))
        .unwrap()
        .delivered[0]
        .message
        .report_id
        .clone()
        .unwrap();
    swarm.exec(
        "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
         VALUES('conv-elsewhere','thread-1','user-1','Other','codex','generated',1,1)",
        [],
    );
    swarm.exec(
        "INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                          thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                          report_timestamp_ms,created_at_ms,updated_at_ms)
         SELECT 'other-run',loop_id,loop_version,user_id,organization_id,repository_id,2,trigger,
                thread_id,'conv-elsewhere',phase,brief_snapshot,max_run_seconds,
                report_timestamp_ms,created_at_ms,updated_at_ms FROM runs WHERE id = ?1",
        params![swarm.run_id],
    );
    swarm.exec(
        "UPDATE orchestration_reports SET run_id = 'other-run' WHERE id = ?1",
        params![id],
    );
    let reader = conversation_of(&swarm, &swarm.a);
    let miss = |id: &str| {
        swarm
            .store
            .orchestration_report(&reader, id, 0)
            .unwrap_err()
    };
    assert_eq!(miss(&id).code, "not_found", "another run's report");
    assert_eq!(miss("rpt_nosuchreport").code, "not_found", "an unknown id");
    assert_eq!(miss(&id).details, miss("rpt_nosuchreport").details);
    let stranger = swarm
        .store
        .orchestration_report("no-such-conversation", &id, 0);
    assert_eq!(stranger.unwrap_err().code, "not_found");
}

#[test]
fn a_report_read_past_its_end_is_a_bad_offset_and_at_its_end_is_empty() {
    let swarm = bound_swarm();
    let id = swarm
        .say(&swarm.leaf, &long_result(INLINE_CHARS + 1))
        .unwrap()
        .delivered[0]
        .message
        .report_id
        .clone()
        .unwrap();
    let reader = conversation_of(&swarm, &swarm.a);
    let end = swarm
        .store
        .orchestration_report(&reader, &id, INLINE_CHARS + 1)
        .unwrap();
    assert_eq!((end.text.as_str(), end.next_offset), ("", None));
    assert_eq!(
        swarm
            .store
            .orchestration_report(&reader, &id, INLINE_CHARS + 2)
            .unwrap_err()
            .code,
        "invalid_arguments"
    );
}

#[test]
fn a_multibyte_report_is_paged_by_characters_so_no_page_splits_one() {
    let swarm = bound_swarm();
    let mut sent = outgoing("parent", MessageKind::Result, "r1");
    sent.text = "é€😀".repeat(5_000);
    let id = swarm.say(&swarm.leaf, &sent).unwrap().delivered[0]
        .message
        .report_id
        .clone()
        .unwrap();
    let reader = conversation_of(&swarm, &swarm.a);
    let page = swarm.store.orchestration_report(&reader, &id, 1).unwrap();
    assert!(page.text.starts_with("€😀é"));
    assert_eq!(page.chars, 15_000);
}

#[test]
fn the_head_a_dependent_is_given_is_the_first_part_of_the_whole_and_its_length() {
    let swarm = bound_swarm();
    let sent = long_result(MESSAGE_MAX_CHARS * 2);
    let id = swarm.say(&swarm.leaf, &sent).unwrap().delivered[0]
        .message
        .report_id
        .clone()
        .unwrap();
    let connection = swarm.store.lock_connection().unwrap();
    let (found, head) = report_head(&connection, &id, INLINE_CHARS)
        .unwrap()
        .unwrap();
    assert_eq!(
        found,
        ReportRef {
            id,
            chars: MESSAGE_MAX_CHARS * 2
        }
    );
    assert_eq!(head, sent.text[..INLINE_CHARS]);
    assert!(report_head(&connection, "rpt_nosuchreport", 10)
        .unwrap()
        .is_none());
}
