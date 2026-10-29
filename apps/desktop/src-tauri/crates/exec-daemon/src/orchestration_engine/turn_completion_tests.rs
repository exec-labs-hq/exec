use super::tests::{item, result_msg, setup, Harness, NOW};
use exec_domain::orchestration::service::DelegateRequest;

fn phase(h: &Harness, wid: &str) -> (String, String) {
    h.store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state, turn_phase FROM orchestration_workers WHERE id=?1",
            [wid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
}

fn end_twice(h: &Harness, wid: &str) {
    for n in 2..=3 {
        h.engine
            .on_managed_turn_ended(wid, 1, false, Some("Waiting for work."), NOW + n)
            .unwrap();
    }
}

#[test]
fn root_turn_completion_stays_idle_without_leaf_reminders() {
    let h = setup();
    let root = h
        .store
        .control_run_for_conversation("user-1", "thread-1", &h.root_conv)
        .unwrap()
        .unwrap();
    {
        let connection = h.store.lock_connection().unwrap();
        connection
            .execute(
                "INSERT INTO conversation_items(
                 id, conversation_id, user_id, sequence, source, kind,
                 content_origin, text_content, created_at
             ) VALUES('root-item', ?1, 'user-1', 1, 'user', 'user_message',
                      'human_provided', 'Coordinate', 1)",
                [&h.root_conv],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO conversation_turns(
                 id, conversation_id, user_item_id, ordinal, harness_id,
                 started_at, terminal_state, completed_at, created_at
             ) VALUES('root-turn', ?1, 'root-item', 1, 'codex',
                      1, 'completed', 2, 1)",
                [&h.root_conv],
            )
            .unwrap();
    }
    assert_eq!(h.engine.settle_pass(NOW + 2).unwrap(), 0);
    end_twice(&h, &root.worker_id);
    assert_eq!(phase(&h, &root.worker_id), ("active".into(), "idle".into()));
    assert!(h.managed.prompts.lock().unwrap().is_empty());
    assert_eq!(h.engine.settle_pass(NOW + 4).unwrap(), 0);
}

#[test]
fn completed_lead_turns_wait_for_live_or_queued_children_and_result_wakes_lead() {
    for queued in [false, true] {
        let h = setup();
        let mut lead = item("lead", "Coordinate");
        lead.role = Some("planner".into());
        let wid = h
            .service
            .delegate(
                &h.root_conv,
                &DelegateRequest {
                    items: vec![lead],
                    window: None,
                },
                NOW,
            )
            .unwrap()
            .receipts[0]
            .worker_id
            .clone();
        h.engine.tick(NOW + 1).unwrap();
        let cid = h.managed.created.lock().unwrap()[0].conversation_id.clone();
        h.service
            .delegate(
                &cid,
                &DelegateRequest {
                    items: vec![item("child", "Investigate")],
                    window: None,
                },
                NOW + 1,
            )
            .unwrap();
        if queued {
            h.store
                .lock_connection()
                .unwrap()
                .execute(
                    "INSERT INTO orchestration_queued_requests(
                     queue_id, user_id, thread_id, parent_conversation_id,
                     role_id, task, title, created_at_ms, parent_worker_id
                 ) VALUES('q1', 'user-1', 'thread-1', ?1,
                          'builtin_investigator', 'Look', 'Queued', 1, ?2)",
                    (&cid, &wid),
                )
                .unwrap();
            h.store
                .lock_connection()
                .unwrap()
                .execute(
                    "UPDATE orchestration_workers SET state='completed' WHERE parent_worker_id=?1",
                    [&wid],
                )
                .unwrap();
        } else {
            h.engine.tick(NOW + 1).unwrap();
        }
        let refused = h
            .service
            .send_fallback(&cid, "Premature result", "premature", NOW + 2)
            .unwrap_err();
        assert_eq!(refused.code, "children_outstanding");
        let prompts = h.managed.prompts.lock().unwrap().len();
        end_twice(&h, &wid);
        assert_eq!(phase(&h, &wid), ("active".into(), "waiting".into()));
        assert_eq!(h.managed.prompts.lock().unwrap().len(), prompts);
        let results: i64 = h
            .store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM orchestration_messages
             WHERE from_worker_id = ?1 AND kind = 'result'",
                [&wid],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(results, 0);
        if !queued {
            let child_cid = h.managed.created.lock().unwrap()[1].conversation_id.clone();
            h.service
                .send(
                    &child_cid,
                    &result_msg("done", "Child complete"),
                    None,
                    NOW + 5,
                )
                .unwrap();
            h.engine.settle_pass(NOW + 6).unwrap();
            h.engine.delivery_pump_pass(NOW + 7).unwrap();
            assert_eq!(phase(&h, &wid), ("active".into(), "running".into()));
            assert!(h
                .managed
                .prompts
                .lock()
                .unwrap()
                .iter()
                .any(|(c, t)| c == &cid && t.contains("Child complete")));
        }
    }
}

#[test]
fn leaf_fallback_uses_result_transaction_and_preserves_provenance() {
    let h = setup();
    let wid = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("leaf", "Look")],
                window: None,
            },
            NOW,
        )
        .unwrap()
        .receipts[0]
        .worker_id
        .clone();
    h.engine.tick(NOW + 1).unwrap();
    end_twice(&h, &wid);
    assert_eq!(phase(&h, &wid).0, "completed");
    let (source, closed): (String, bool) = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT message.result_source, worker.children_closed_at_ms IS NOT NULL
         FROM orchestration_messages AS message
         JOIN orchestration_workers AS worker ON worker.id = message.from_worker_id
         WHERE message.from_worker_id = ?1 AND message.kind = 'result'",
            [&wid],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(source, "fallback");
    assert!(closed);
}

#[test]
fn a_long_final_message_settles_the_worker_and_is_kept_whole_as_a_report() {
    let h = setup();
    let wid = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("leaf", "Look")],
                window: None,
            },
            NOW,
        )
        .unwrap()
        .receipts[0]
        .worker_id
        .clone();
    h.engine.tick(NOW + 1).unwrap();
    let long = "Finding. ".repeat(8_000);
    for n in 2..=3 {
        h.engine
            .on_managed_turn_ended(&wid, 1, false, Some(&long), NOW + n)
            .unwrap();
    }
    assert_eq!(
        phase(&h, &wid).0,
        "completed",
        "it is not left unable to finish"
    );
    let (carried, report): (String, Option<String>) = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT text, report_id FROM orchestration_messages
             WHERE from_worker_id = ?1 AND kind = 'result'",
            [&wid],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert!(
        carried.chars().count() <= 4000 && report.is_some(),
        "{carried}"
    );
}

/// The reminder is the agent's only guide to finishing, so the address it names must be
/// one `orchestration_send` accepts. Following it word for word has to reach the parent.
#[test]
fn the_reminder_names_an_address_the_agent_can_send_to() {
    let h = setup();
    let wid = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("leaf", "Look")],
                window: None,
            },
            NOW,
        )
        .unwrap()
        .receipts[0]
        .worker_id
        .clone();
    h.engine.tick(NOW + 1).unwrap();
    let cid = h.managed.created.lock().unwrap()[0].conversation_id.clone();
    h.managed.prompts.lock().unwrap().clear();
    h.engine
        .on_managed_turn_ended(&wid, 1, false, Some("Done."), NOW + 2)
        .unwrap();
    let reminder = h.managed.prompts.lock().unwrap().last().cloned().unwrap().1;
    let address = reminder
        .split("report your result to `\"")
        .nth(1)
        .and_then(|rest| rest.split("\"`").next())
        .expect("the reminder names the address to report to");
    let mut result = result_msg("done", "All good");
    result.to = address.into();
    h.service
        .send(&cid, &result, None, NOW + 3)
        .unwrap_or_else(|refusal| panic!("`{address}` was refused: {}", refusal.code));
}
