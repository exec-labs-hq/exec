//! Controlled-clock coverage of the actual parked personal-root message pump.
use super::*;
use exec_domain::orchestration::message::{Authority, Relation, SenderKind, SystemEvent};
use exec_domain::store::orchestration::{insert_message, NewMessage, PersonSend, Sender};

fn personal() -> Harness {
    let h = setup();
    h.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE threads SET repository_id=NULL,kind='task',branch='' WHERE id='thread-1';
         UPDATE runs SET repository_id=NULL WHERE parent_conversation_id='conv-root';
         UPDATE conversations SET purpose='personal' WHERE id='conv-root';",
        )
        .unwrap();
    park(&h);
    h
}
fn root(h: &Harness) -> String {
    h.store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT id FROM orchestration_workers WHERE run_id=?1 AND parent_worker_id IS NULL",
            [&h.run_id],
            |r| r.get(0),
        )
        .unwrap()
}
fn park(h: &Harness) {
    h.store.lock_connection().unwrap().execute("UPDATE orchestration_workers SET turn_phase='waiting' WHERE run_id=?1 AND parent_worker_id IS NULL",[&h.run_id]).unwrap();
}
fn notice(h: &Harness, key: &str, at: i64) -> String {
    let parent = root(h);
    let inserted = insert_message(
        &h.store.lock_connection().unwrap(),
        &NewMessage {
            run_id: &h.run_id,
            from: Sender {
                kind: SenderKind::System,
                worker_id: None,
                generation: None,
                path: "system",
            },
            to_worker_id: &parent,
            to_path: "/root",
            relation: Relation::System,
            kind: MessageKind::Status,
            authority: Authority::Advisory,
            re_message_id: None,
            interrupt: false,
            outcome: None,
            metrics_json: None,
            text: key,
            artifacts_json: "[]",
            idempotency_key: key,
            event: Some(SystemEvent::Settled),
            about_worker_id: Some(&parent),
            result_source: None,
            report_id: None,
            now_ms: at,
        },
    )
    .unwrap();
    match inserted {
        exec_domain::store::orchestration::InsertOutcome::Inserted(row) => row.message_id,
        _ => panic!("expected new notice"),
    }
}
fn spent(h: &Harness) -> i64 {
    h.store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT wakes_in_window FROM orchestration_parent_wakes WHERE run_id=?1",
            [&h.run_id],
            |r| r.get(0),
        )
        .unwrap_or(0)
}

#[test]
fn personal_wake_debounces_batches_and_cools_down_using_undelivered_rows() {
    let h = personal();
    notice(&h, "one", NOW);
    notice(&h, "two", NOW + 1_000);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 1_999).unwrap(), 0);
    assert!(h.managed.prompts.lock().unwrap().is_empty());
    assert_eq!(h.engine.delivery_pump_pass(NOW + 2_000).unwrap(), 2);
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 1);
    assert_eq!(spent(&h), 1);
    park(&h);
    // The first two remain unacknowledged in the inbox, but already delivered.
    // A smaller newly-undelivered count must still yield a new wake.
    let third = notice(&h, "three", NOW + 2_001);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 6_999).unwrap(), 0);
    assert_eq!(row(&h, &third).delivered_at_ms, None);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 7_000).unwrap(), 1);
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 2);
    assert_eq!(spent(&h), 2);
}

#[test]
fn personal_wake_cap_is_native_paused_state_but_human_directive_still_delivers() {
    let h = personal();
    h.store.anchor_parent_wake(&h.run_id, NOW - 10_000).unwrap();
    h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_parent_wakes SET wakes_in_window=14 WHERE run_id=?1",
            [&h.run_id],
        )
        .unwrap();
    notice(&h, "fifteenth", NOW);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 2_000).unwrap(), 1);
    assert_eq!(spent(&h), 15);
    park(&h);
    let pending = notice(&h, "sixteenth", NOW + 7_000);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 9_000).unwrap(), 0);
    assert_eq!(row(&h, &pending).delivered_at_ms, None);
    assert!(h
        .store
        .thread_orchestration("user-1", "thread-1", NOW + 9_000)
        .unwrap()
        .unwrap()
        .wakes_paused_at_ms
        .is_some());
    let sent = h
        .service
        .person_send(
            "user-1",
            &PersonSend {
                run_id: h.run_id.clone(),
                to: "/root".into(),
                kind: MessageKind::Directive,
                text: "Please continue now".into(),
                re: None,
                interrupt: false,
                key: "human".into(),
            },
            NOW + 9_001,
        )
        .unwrap();
    assert!(h.engine.delivery_pump_pass(NOW + 9_002).unwrap() > 0);
    assert!(row(&h, &sent.message.message_id).delivered_at_ms.is_some());
}

#[test]
fn personal_failed_prompt_spends_budget_and_obeys_cooldown_before_retry() {
    let h = personal();
    let mid = notice(&h, "retry", NOW);
    *h.managed.fail_next_prompt.lock().unwrap() = 1;
    assert_eq!(h.engine.delivery_pump_pass(NOW + 2_000).unwrap(), 0);
    assert_eq!(spent(&h), 1, "failed attempts must spend budget");
    assert_eq!(row(&h, &mid).delivered_at_ms, None);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 6_999).unwrap(), 0);
    assert_eq!(spent(&h), 1);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 7_000).unwrap(), 1);
    assert_eq!(spent(&h), 2);
}

#[test]
fn legacy_task_and_project_parked_delivery_keep_existing_immediate_behavior() {
    for legacy_task in [false, true] {
        let h = setup();
        if legacy_task {
            h.store.lock_connection().unwrap().execute_batch("UPDATE threads SET repository_id=NULL,kind='task',branch=''; UPDATE runs SET repository_id=NULL;").unwrap();
        }
        park(&h);
        notice(&h, "ordinary", NOW);
        assert_eq!(h.engine.delivery_pump_pass(NOW + 1).unwrap(), 1);
        assert_eq!(spent(&h), 0);
    }
}

#[test]
fn personal_human_interrupt_bypasses_paused_autonomous_budget() {
    let h = personal();
    h.store.anchor_parent_wake(&h.run_id, NOW).unwrap();
    h.store.lock_connection().unwrap().execute("UPDATE orchestration_parent_wakes SET wakes_in_window=15,paused_at_ms=?2 WHERE run_id=?1",(&h.run_id,NOW)).unwrap();
    let sent = h
        .service
        .person_send(
            "user-1",
            &PersonSend {
                run_id: h.run_id.clone(),
                to: "/root".into(),
                kind: MessageKind::Directive,
                text: "Stop and change direction".into(),
                re: None,
                interrupt: true,
                key: "urgent-human".into(),
            },
            NOW + 1,
        )
        .unwrap();
    assert_eq!(h.engine.delivery_pump_pass(NOW + 2).unwrap(), 1);
    assert_eq!(
        *h.managed.stopped.lock().unwrap(),
        vec![(h.root_conv.clone(), true)]
    );
    assert!(row(&h, &sent.message.message_id).delivered_at_ms.is_some());
}

#[test]
fn personal_child_directive_keeps_immediate_delivery() {
    let h = personal();
    let child = spawn_one(&h, "child", "codex");
    h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET turn_phase='waiting' WHERE id=?1",
            [&child],
        )
        .unwrap();
    let mid = send_dir(&h, "child", "Work on this now", "child-now", NOW + 2);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 1);
    assert!(row(&h, &mid).delivered_at_ms.is_some());
    assert_eq!(spent(&h), 0);
}

#[test]
fn personal_run_awaiting_human_does_not_automatically_wake() {
    let h = personal();
    h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='needs_human' WHERE id=?1",
            [&h.run_id],
        )
        .unwrap();
    let mid = notice(&h, "pending-after-restore", NOW);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 10_000).unwrap(), 0);
    assert_eq!(row(&h, &mid).delivered_at_ms, None);
    assert_eq!(spent(&h), 0);
}

#[path = "personal_wake_batch_tests.rs"]
mod batch;
