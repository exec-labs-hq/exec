//! A parked coordinator must learn that workers ended, including startup failures.

#[path = "delivery_wake_bounds_tests.rs"]
mod bounds;

use super::*;
use crate::orchestration_engine::tests::result_msg;
use exec_domain::orchestration::service::Ending;

fn park_root(h: &Harness) {
    h.store.lock_connection().unwrap().execute(
        "UPDATE orchestration_workers SET turn_phase = 'waiting' WHERE run_id = ?1 AND parent_worker_id IS NULL",
        [&h.run_id],
    ).unwrap();
    h.managed.prompts.lock().unwrap().clear();
}

fn quiet_notices(h: &Harness, recipient: &str, path: &str, about_worker: &str) {
    use exec_domain::orchestration::message::{Authority, Relation, SenderKind, SystemEvent};
    use exec_domain::store::orchestration::{insert_message, NewMessage, Sender};
    for i in 0..200 {
        let connection = h.store.lock_connection().unwrap();
        insert_message(
            &connection,
            &NewMessage {
                run_id: &h.run_id,
                from: Sender {
                    kind: SenderKind::System,
                    worker_id: None,
                    generation: None,
                    path: "system",
                },
                to_worker_id: recipient,
                to_path: path,
                relation: Relation::System,
                kind: MessageKind::Status,
                authority: Authority::Advisory,
                re_message_id: None,
                interrupt: false,
                outcome: None,
                metrics_json: None,
                text: "A worker started",
                artifacts_json: "[]",
                idempotency_key: &format!("quiet-{i}"),
                event: Some(SystemEvent::Started),
                about_worker_id: Some(about_worker),
                result_source: None,
                report_id: None,
                now_ms: NOW + 2,
            },
        )
        .unwrap();
    }
}

#[test]
fn failed_leads_and_cancelled_dependency_wake_coordinator_once() {
    let h = setup();
    let mut synth = item("synth", "Combine the findings");
    synth.depends_on = vec!["lead_a".into(), "lead_b".into()];
    let out = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![
                    item("lead_a", "Research A"),
                    item("lead_b", "Research B"),
                    synth,
                ],
                window: Some(3),
            },
            NOW,
        )
        .unwrap();
    h.engine.tick(NOW + 1).unwrap();
    park_root(&h);
    for receipt in out.receipts.iter().take(2) {
        h.service
            .finalize(
                &receipt.worker_id,
                1,
                Ending::Failed("spawn_failed"),
                NOW + 2,
            )
            .unwrap();
    }

    assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 3);
    let prompts = h.managed.prompts.lock().unwrap();
    assert_eq!(prompts.len(), 1, "one coherent wake, not concurrent sends");
    assert_eq!(prompts[0].0, h.root_conv);
    for text in [
        "lead_a failed",
        "lead_b failed",
        "synth could not run: dependency_failed",
    ] {
        assert!(prompts[0].1.contains(text), "{}", prompts[0].1);
    }
    drop(prompts);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 4).unwrap(), 0);
}

#[test]
fn simultaneous_results_share_one_wake_and_do_not_replay() {
    let h = setup();
    let out = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("lead_a", "Research A"), item("lead_b", "Research B")],
                window: Some(2),
            },
            NOW,
        )
        .unwrap();
    h.engine.tick(NOW + 1).unwrap();
    park_root(&h);
    for (i, receipt) in out.receipts.iter().enumerate() {
        let cid: String = h.store.lock_connection().unwrap().query_row(
            "SELECT child_conversation_id FROM orchestration_worker_attempts WHERE worker_id = ?1",
            [&receipt.worker_id], |r| r.get(0),
        ).unwrap();
        send_raw(
            &h,
            &cid,
            &result_msg(&format!("result-{i}"), &format!("finding-{i}")),
            NOW + 2,
        );
    }

    assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 2);
    let prompts = h.managed.prompts.lock().unwrap();
    assert_eq!(prompts.len(), 1);
    assert!(prompts[0].1.contains("finding-0"));
    assert!(prompts[0].1.contains("finding-1"));
    drop(prompts);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 4).unwrap(), 0);
}

#[test]
fn progress_and_started_notices_do_not_wake_parked_coordinator() {
    let h = setup();
    spawn_one(&h, "child", "codex");
    park_root(&h);
    let cid = cid_of(&h);
    send_raw(
        &h,
        &cid,
        &msg(
            "parent",
            MessageKind::Status,
            "Still researching",
            "progress",
            false,
        ),
        NOW + 2,
    );
    assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 0);
    assert!(h.managed.prompts.lock().unwrap().is_empty());
}

#[test]
fn quiet_notice_backlog_cannot_hide_a_worker_failure() {
    let h = setup();
    let wid = spawn_one(&h, "child", "codex");
    park_root(&h);
    let parent: String = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT id FROM orchestration_workers WHERE run_id = ?1 AND parent_worker_id IS NULL",
            [&h.run_id],
            |r| r.get(0),
        )
        .unwrap();
    quiet_notices(&h, &parent, "/root", &wid);
    h.service
        .finalize(&wid, 1, Ending::Failed("spawn_failed"), NOW + 3)
        .unwrap();
    assert_eq!(h.engine.delivery_pump_pass(NOW + 4).unwrap(), 1);
    assert!(h.managed.prompts.lock().unwrap()[0]
        .1
        .contains("child failed"));
}

#[test]
fn quiet_notice_backlog_cannot_hide_an_interrupt() {
    let h = setup();
    let wid = spawn_one(&h, "child", "codex");
    let cid = cid_of(&h);
    h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET turn_phase = 'waiting' WHERE id = ?1",
            [&wid],
        )
        .unwrap();
    h.managed.prompts.lock().unwrap().clear();
    quiet_notices(&h, &wid, "/root/child", &wid);
    let mid = send_int(
        &h,
        "child",
        "pivot after the progress backlog",
        "late-interrupt",
        NOW + 3,
    );

    assert_eq!(h.engine.delivery_pump_pass(NOW + 4).unwrap(), 1);
    assert_eq!(*h.managed.stopped.lock().unwrap(), vec![(cid, true)]);
    let prompts = h.managed.prompts.lock().unwrap();
    assert_eq!(prompts.len(), 1);
    assert!(prompts[0].1.contains("pivot after the progress backlog"));
    drop(prompts);
    assert_eq!(row(&h, &mid).interrupt_started_at_ms, Some(NOW + 4));
    assert_eq!(row(&h, &mid).delivered_at_ms, Some(NOW + 4));
    assert_eq!(h.engine.delivery_pump_pass(NOW + 5).unwrap(), 0);
    assert_eq!(h.managed.stopped.lock().unwrap().len(), 1);
}

#[test]
fn failed_batch_delivery_releases_claims_for_the_next_tick() {
    let h = setup();
    let wid = spawn_one(&h, "child", "codex");
    park_root(&h);
    h.service
        .finalize(&wid, 1, Ending::Failed("spawn_failed"), NOW + 2)
        .unwrap();
    *h.managed.fail_next_prompt.lock().unwrap() = 1;
    assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 0);
    assert!(h.managed.prompts.lock().unwrap().is_empty());
    assert_eq!(h.engine.delivery_pump_pass(NOW + 4).unwrap(), 1);
    assert_eq!(h.managed.prompts.lock().unwrap().len(), 1);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 5).unwrap(), 0);
}
