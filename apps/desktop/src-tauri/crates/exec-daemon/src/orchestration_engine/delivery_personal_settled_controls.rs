use super::*;

#[test]
fn personal_settled_failure_and_stop_still_prompt_after_a_delivered_ok_result() {
    for ending in [Ending::Failed("spawn_failed"), Ending::Stopped("cancelled")] {
        let (h, worker, cid) = case(true);
        result(&h, &cid);
        h.engine.delivery_pump_pass(NOW + 2_002).unwrap();
        let notice = settle(&h, &worker, ending, NOW + 2_003);
        park(&h);
        assert_eq!(h.engine.delivery_pump_pass(NOW + 9_000).unwrap(), 1);
        assert_eq!(delivery(&h, &notice).lane.as_deref(), Some("wake"));
        assert_eq!(h.managed.prompts.lock().unwrap().len(), 2);
    }
}

#[test]
fn personal_settled_needs_explicit_ok_same_generation_same_recipient_result() {
    for change in [
        "result_source='fallback'",
        "outcome='failed'",
        "from_generation=2",
        "to_worker_id=from_worker_id",
        "from_kind='system'",
    ] {
        let (h, worker, cid) = case(true);
        let result = result(&h, &cid);
        h.engine.delivery_pump_pass(NOW + 2_002).unwrap();
        let notice = settle(&h, &worker, Ending::Reported, NOW + 2_003);
        h.store
            .lock_connection()
            .unwrap()
            .execute(
                &format!("UPDATE orchestration_messages SET {change} WHERE message_id=?1"),
                [&result],
            )
            .unwrap();
        park(&h);
        assert_eq!(
            h.engine.delivery_pump_pass(NOW + 9_000).unwrap(),
            1,
            "{change}"
        );
        assert_eq!(
            delivery(&h, &notice).lane.as_deref(),
            Some("wake"),
            "{change}"
        );
    }
}

#[test]
fn personal_settled_without_a_result_or_with_wrong_notice_generation_still_wakes() {
    let (h, worker, _) = case(true);
    assert!(h
        .store
        .settle_worker_attempt(&worker, 1, "succeeded", None, NOW + 2)
        .unwrap());
    assert_eq!(h.engine.delivery_pump_pass(NOW + 2_002).unwrap(), 1);
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 1);
    let (h, worker, cid) = case(true);
    result(&h, &cid);
    h.engine.delivery_pump_pass(NOW + 2_002).unwrap();
    let notice = settle(&h, &worker, Ending::Reported, NOW + 2_003);
    h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_messages SET idempotency_key=?2 WHERE message_id=?1",
            (&notice, format!("settled:{worker}:2")),
        )
        .unwrap();
    park(&h);
    h.engine.delivery_pump_pass(NOW + 9_000).unwrap();
    assert_eq!(delivery(&h, &notice).lane.as_deref(), Some("wake"));
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 2);
}

#[test]
fn personal_settled_project_and_legacy_task_keep_the_existing_wake() {
    for legacy_task in [false, true] {
        let (h, worker, cid) = case(false);
        if legacy_task {
            h.store.lock_connection().unwrap().execute_batch(
                "UPDATE threads SET repository_id=NULL,kind='task',branch=''; UPDATE runs SET repository_id=NULL;"
            ).unwrap();
        }
        result(&h, &cid);
        h.engine.delivery_pump_pass(NOW + 2_002).unwrap();
        let notice = settle(&h, &worker, Ending::Reported, NOW + 2_003);
        park(&h);
        assert_eq!(h.engine.delivery_pump_pass(NOW + 9_000).unwrap(), 1);
        assert_eq!(delivery(&h, &notice).lane.as_deref(), Some("wake"));
        assert_eq!(h.managed.prompts.lock().unwrap().len(), 2);
        assert_eq!(spent(&h), 0);
    }
}
