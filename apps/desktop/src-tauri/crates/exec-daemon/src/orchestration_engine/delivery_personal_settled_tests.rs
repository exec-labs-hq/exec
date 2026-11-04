//! Only an already delivered explicit success can replace a second personal wake.
use super::*;
use crate::orchestration_engine::tests::NOW;
use exec_domain::orchestration::service::Ending;

#[path = "delivery_personal_settled_fixture.rs"]
mod fixture;
use fixture::*;

#[path = "delivery_personal_settled_controls.rs"]
mod controls;

#[path = "personal_root_wake_tests.rs"]
mod personal_root_wake_tests;

#[test]
fn personal_settled_after_delivered_result_is_receipted_without_another_wake() {
    let (h, worker, cid) = case(true);
    let result = result(&h, &cid);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 2_002).unwrap(), 1);
    assert!(delivery(&h, &result).delivered_at_ms.is_some());
    let notice = settle(&h, &worker, Ending::Reported, NOW + 2_003);
    park(&h);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 9_000).unwrap(), 1);
    assert_eq!(
        h.managed.prompts.lock().unwrap().len(),
        1,
        "settling must not prompt again"
    );
    assert_eq!(spent(&h), 1);
    assert_eq!(delivery(&h, &notice).lane.as_deref(), Some("in_band"));
    assert_eq!(delivery(&h, &notice).delivered_at_ms, Some(NOW + 9_000));
    let db = h.store.lock_connection().unwrap();
    let (kept,acked):(i64,i64)=db.query_row(
        "SELECT (SELECT COUNT(*) FROM orchestration_messages WHERE message_id=?1),
         COALESCE((SELECT acked_through FROM orchestration_inboxes WHERE worker_id=(SELECT to_worker_id FROM orchestration_messages WHERE message_id=?1)),0)",
        [&notice], |r|Ok((r.get(0)?,r.get(1)?)),
    ).unwrap();
    assert_eq!((kept, acked), (1, 0));
}

#[test]
fn personal_settled_and_unsent_result_still_share_one_existing_prompt() {
    let (h, worker, cid) = case(true);
    let result = result(&h, &cid);
    let notice = settle(&h, &worker, Ending::Reported, NOW + 3);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 2_003).unwrap(), 2);
    let prompts = h.managed.prompts.lock().unwrap();
    assert_eq!(prompts.len(), 1);
    assert!(prompts[0].1.contains("The answer is ready"));
    assert!(prompts[0].1.contains("child finished"));
    drop(prompts);
    for id in [result, notice] {
        assert_eq!(delivery(&h, &id).lane.as_deref(), Some("wake"));
    }
    assert_eq!(spent(&h), 1);
}

#[test]
fn personal_settled_failed_prompt_keeps_both_rows_until_successful_delivery() {
    let (h, worker, cid) = case(true);
    let result = result(&h, &cid);
    let notice = settle(&h, &worker, Ending::Reported, NOW + 3);
    *h.managed.fail_next_prompt.lock().unwrap() = 1;
    assert_eq!(h.engine.delivery_pump_pass(NOW + 2_003).unwrap(), 0);
    for id in [&result, &notice] {
        assert_eq!(delivery(&h, id).delivered_at_ms, None);
    }
    assert_eq!(h.engine.delivery_pump_pass(NOW + 7_003).unwrap(), 2);
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 1);
    assert_eq!(spent(&h), 2);
}

#[test]
fn personal_settled_suppression_does_not_spend_even_when_autonomous_budget_paused() {
    let (h, worker, cid) = case(true);
    result(&h, &cid);
    h.engine.delivery_pump_pass(NOW + 2_002).unwrap();
    let notice = settle(&h, &worker, Ending::Reported, NOW + 2_003);
    park(&h);
    h.store.lock_connection().unwrap().execute(
        "UPDATE orchestration_parent_wakes SET wakes_in_window=15,paused_at_ms=?2 WHERE run_id=?1",
        (&h.run_id,NOW+2_004),
    ).unwrap();
    assert_eq!(h.engine.delivery_pump_pass(NOW + 2_005).unwrap(), 1);
    assert_eq!(delivery(&h, &notice).lane.as_deref(), Some("in_band"));
    assert_eq!(spent(&h), 15);
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 1);
}

#[test]
fn personal_settled_receipt_drain_is_one_bounded_page_then_delivers_later_work() {
    use exec_domain::store::orchestration::PersonSend;
    let (h, worker, cid) = case(true);
    let result = result(&h, &cid);
    h.engine.delivery_pump_pass(NOW + 2_002).unwrap();
    let notice = settle(&h, &worker, Ending::Reported, NOW + 2_003);
    for index in 0..200 {
        clone_receipt(&h, &worker, &result, &notice, index);
    }
    let directive = h
        .service
        .person_send(
            "user-1",
            &PersonSend {
                run_id: h.run_id.clone(),
                to: "/root".into(),
                kind: MessageKind::Directive,
                text: "Now explain the findings".into(),
                re: None,
                interrupt: false,
                key: "later-work".into(),
            },
            NOW + 3_000,
        )
        .unwrap()
        .message
        .message_id;
    park(&h);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 9_000).unwrap(), 200);
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 1);
    assert_eq!(spent(&h), 1);
    assert_eq!(delivery(&h, &directive).delivered_at_ms, None);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 9_001).unwrap(), 2);
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 2);
    assert!(delivery(&h, &directive).delivered_at_ms.is_some());
    assert_eq!(h.engine.delivery_pump_pass(NOW + 9_002).unwrap(), 0);
}
