//! Unknown process quiescence must retain its fence and settle its lifecycle.

use exec_domain::orchestration::message::MessageKind;
use exec_domain::orchestration::service::DelegateRequest;
use exec_domain::store::orchestration::lease_held;

use crate::orchestration_engine::tests::{item, result_msg, setup, NOW};

#[test]
fn timed_out_writer_reports_failure_closes_questions_and_retains_its_write_fence() {
    let h = setup();
    let mut writer = item("writer", "Apply the fix");
    writer.role = Some("implementer".into());
    let delegated = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![writer.clone()],
                window: None,
            },
            NOW,
        )
        .unwrap();
    let wid = &delegated.receipts[0].worker_id;
    h.engine.tick(NOW + 1).unwrap();
    let cid = h.managed.created.lock().unwrap()[0].conversation_id.clone();
    let mut question = result_msg("question", "Which option should I use?");
    question.kind = MessageKind::Question;
    question.outcome = None;
    h.service.send(&cid, &question, None, NOW + 2).unwrap();
    h.service
        .send(&cid, &result_msg("done", "Finished"), None, NOW + 3)
        .unwrap();
    h.managed.not_quiescent.lock().unwrap().insert(cid);
    let timed_out = NOW + 3 + super::QUIESCENCE_TIMEOUT_MS;
    assert_eq!(h.engine.settle_pass(timed_out).unwrap(), 1);

    let connection = h.store.lock_connection().unwrap();
    let notice: Option<String> = connection
        .query_row(
            "SELECT text FROM orchestration_messages WHERE about_worker_id=?1 AND event='settled'",
            [wid],
            |row| row.get(0),
        )
        .ok();
    assert_eq!(notice.as_deref(), Some("/root/writer failed."));
    let resolution: Option<String> = connection.query_row(
        "SELECT resolution FROM orchestration_messages WHERE from_worker_id=?1 AND kind='question'",
        [wid], |row| row.get(0),
    ).unwrap();
    assert_eq!(resolution.as_deref(), Some("stopped"));
    let closed: bool = connection
        .query_row(
            "SELECT children_closed_at_ms IS NOT NULL FROM orchestration_workers WHERE id=?1",
            [wid],
            |row| row.get(0),
        )
        .unwrap();
    assert!(closed);
    assert!(lease_held(&connection, "thread-1").unwrap());
    drop(connection);

    writer.name = Some("replacement".into());
    h.service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![writer],
                window: None,
            },
            timed_out + 1,
        )
        .unwrap();
    h.engine.tick(timed_out + 2).unwrap();
    assert_eq!(
        h.managed.created.lock().unwrap().len(),
        1,
        "the unconfirmed writer still fences its worktree"
    );
    assert!(lease_held(&h.store.lock_connection().unwrap(), "thread-1").unwrap());
    assert_eq!(h.engine.settle_pass(timed_out + 3).unwrap(), 0);
}

#[test]
fn timed_out_isolated_writer_is_reported_and_cannot_be_pruned() {
    use crate::orchestration_engine::e2e_fixture::{now, E2e};
    use serde_json::json;

    let e = E2e::new();
    e.root().call(
        "orchestration_delegate",
        json!({"items": [
            {"name": "writer", "role": "implementer", "task": "Apply fix", "isolation": "worktree"}
        ]}),
    );
    e.tick();
    let cid = e.conversation_of("/root/writer");
    let wid = e.worker_column("/root/writer", "w.id");
    let child = std::path::PathBuf::from(e.worker_column("/root/writer", "w.child_worktree_path"));
    e.managed.not_quiescent.lock().unwrap().insert(cid);
    e.worker("/root/writer").call(
        "orchestration_send",
        json!({
            "to": "parent", "kind": "result", "outcome": "ok", "text": "done", "key": "done"
        }),
    );
    e.engine
        .tick(now() + super::QUIESCENCE_TIMEOUT_MS + 1)
        .unwrap();
    assert_eq!(e.worker_column("/root/writer", "w.state"), "failed");
    assert!(child.is_dir());
    assert!(e
        .store
        .orchestration_prunable_worktrees(&e.run_id)
        .unwrap()
        .is_empty());
    let notices: i64 = e.store.lock_connection().unwrap().query_row(
        "SELECT COUNT(*) FROM orchestration_messages WHERE about_worker_id=?1 AND event='settled'",
        [&wid], |row| row.get(0),
    ).unwrap();
    assert_eq!(
        notices, 1,
        "the retained worktree still has a terminal lifecycle notice"
    );
}

/// A worker that has reported keeps its session until its turn ends. A real run closed it a
/// second after the result, so the chat showed an interrupted turn with no final message.
fn reported_worker_with_open_turn(
    h: &crate::orchestration_engine::tests::Harness,
) -> (String, String) {
    let delegated = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("scout", "Research the thing")],
                window: None,
            },
            NOW,
        )
        .unwrap();
    let wid = delegated.receipts[0].worker_id.clone();
    h.engine.tick(NOW + 1).unwrap();
    let cid = h.managed.created.lock().unwrap()[0].conversation_id.clone();
    h.service
        .send(&cid, &result_msg("done", "Findings"), None, NOW + 2)
        .unwrap();
    h.managed.open_turns.lock().unwrap().insert(cid.clone());
    (wid, cid)
}

fn worker_state(h: &crate::orchestration_engine::tests::Harness, wid: &str) -> String {
    h.store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state FROM orchestration_workers WHERE id=?1",
            [wid],
            |r| r.get(0),
        )
        .unwrap()
}

#[test]
fn a_reported_worker_is_not_closed_while_its_turn_is_still_open() {
    let h = setup();
    let (wid, cid) = reported_worker_with_open_turn(&h);

    assert_eq!(h.engine.settle_pass(NOW + 3).unwrap(), 0);
    assert_eq!(worker_state(&h, &wid), "active");
    assert!(h.managed.stopped.lock().unwrap().is_empty());

    h.managed.open_turns.lock().unwrap().remove(&cid);
    assert_eq!(h.engine.settle_pass(NOW + 4).unwrap(), 1);
    assert_eq!(worker_state(&h, &wid), "completed");
}

#[test]
fn a_reported_worker_that_never_ends_its_turn_is_closed_after_the_grace_period() {
    let h = setup();
    let (wid, _cid) = reported_worker_with_open_turn(&h);

    assert_eq!(
        h.engine
            .settle_pass(NOW + 2 + super::QUIESCENCE_GRACE_MS - 1)
            .unwrap(),
        0
    );
    assert_eq!(
        h.engine
            .settle_pass(NOW + 2 + super::QUIESCENCE_GRACE_MS)
            .unwrap(),
        1
    );
    assert_eq!(worker_state(&h, &wid), "completed");
}
