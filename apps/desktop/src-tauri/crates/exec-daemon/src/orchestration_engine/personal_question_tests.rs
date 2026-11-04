//! A personal worker's unanswered question is a wait, not a missing result.
use crate::orchestration_engine::executor_managed::TurnEndOutcome;
use crate::orchestration_engine::tests::{item, setup, Harness, NOW};
use exec_domain::orchestration::message::MessageKind;
use exec_domain::orchestration::outgoing::Outgoing;
use exec_domain::orchestration::service::{DelegateRequest, Ending};
use exec_domain::store::orchestration::{LeaseAction, PersonSend};

#[path = "personal_question_auth_tests.rs"]
mod auth;

fn personal(legacy: bool) -> Harness {
    let h = setup();
    h.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE threads SET repository_id=NULL,kind='task',branch='' WHERE id='thread-1';
         UPDATE runs SET repository_id=NULL WHERE parent_conversation_id='conv-root';",
        )
        .unwrap();
    if !legacy {
        h.store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE conversations SET purpose='personal' WHERE id='conv-root'",
                [],
            )
            .unwrap();
    }
    h
}

fn start(h: &Harness, dependent: bool) -> (String, String) {
    let mut writer = item("writer", "Ask before making the change");
    writer.role = Some("implementer".into());
    let mut items = vec![writer];
    if dependent {
        let mut next = item("dependent", "Use the completed change");
        next.depends_on = vec!["writer".into()];
        items.push(next);
    }
    let accepted = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items,
                window: None,
            },
            NOW,
        )
        .unwrap();
    let worker = accepted.receipts[0].worker_id.clone();
    h.engine.tick(NOW + 1).unwrap();
    let conversation = h.managed.created.lock().unwrap()[0].conversation_id.clone();
    h.managed.prompts.lock().unwrap().clear();
    (worker, conversation)
}

fn ask(h: &Harness, conversation: &str) -> String {
    let question = Outgoing {
        to: "parent".into(),
        kind: MessageKind::Question,
        text: "Which option should I use?".into(),
        re: None,
        interrupt: false,
        artifacts: vec![],
        outcome: None,
        metrics: None,
        key: "choice".into(),
    };
    h.service
        .send(conversation, &question, None, NOW + 2)
        .unwrap()
        .delivered[0]
        .message
        .message_id
        .clone()
}

fn end(h: &Harness, worker: &str, now: i64) -> TurnEndOutcome {
    h.engine
        .on_managed_turn_ended(worker, 1, false, Some("Waiting for your answer."), now)
        .unwrap()
}

fn count(h: &Harness, sql: &str, id: &str) -> i64 {
    h.store
        .lock_connection()
        .unwrap()
        .query_row(sql, [id], |r| r.get(0))
        .unwrap()
}

fn waiting(h: &Harness, worker: &str, question: &str) {
    let state:(String,String,String,Option<i64>)=h.store.lock_connection().unwrap().query_row(
        "SELECT worker.state,worker.turn_phase,attempt.state,attempt.ended_at_ms FROM orchestration_workers worker JOIN orchestration_worker_attempts attempt ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation WHERE worker.id=?1",
        [worker],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
    ).unwrap();
    assert_eq!(
        state,
        ("active".into(), "waiting".into(), "running".into(), None)
    );
    assert_eq!(count(h,"SELECT COUNT(*) FROM orchestration_messages WHERE message_id=?1 AND resolved_at_ms IS NULL",question),1);
    assert_eq!(count(h,"SELECT COUNT(*) FROM orchestration_messages WHERE from_worker_id=?1 AND (kind='result' OR event='nudged')",worker),0);
}

fn grant(h: &Harness, conversation: &str) -> (String, i64, Option<i64>) {
    h.store.lock_connection().unwrap().query_row(
        "SELECT orchestration,expires_at_ms,revoked_at_ms FROM mcp_conversation_capabilities WHERE conversation_id=?1",
        [conversation],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).unwrap()
}

#[test]
fn personal_question_turn_completion_parks_without_nudge_or_fallback() {
    let h = personal(false);
    let (worker, conversation) = start(&h, false);
    let question = ask(&h, &conversation);
    let before = grant(&h, &conversation);
    for now in [NOW + 3, NOW + 4] {
        end(&h, &worker, now);
    }
    waiting(&h, &worker, &question);
    assert_eq!(grant(&h, &conversation), before);
    assert!(h.managed.prompts.lock().unwrap().is_empty());
    assert!(h.managed.stopped.lock().unwrap().is_empty());
}

#[test]
fn personal_question_25_hours_preserves_question_attempt_fence_and_dependent() {
    let h = personal(false);
    let (worker, conversation) = start(&h, true);
    let question = ask(&h, &conversation);
    let before_grant = grant(&h, &conversation);
    let before_lease = h
        .service
        .lease(&h.root_conv, LeaseAction::Status, NOW + 2)
        .unwrap()
        .holder
        .unwrap();
    let later = NOW + 25 * 3_600_000;
    for now in [NOW + 3, later] {
        end(&h, &worker, now);
    }
    h.service.dispatch(&h.run_id, later).unwrap();
    waiting(&h, &worker, &question);
    assert_eq!(grant(&h, &conversation), before_grant);
    assert_eq!(
        h.service
            .lease(&h.root_conv, LeaseAction::Status, later)
            .unwrap()
            .holder,
        Some(before_lease)
    );
    assert_eq!(count(&h,"SELECT COUNT(*) FROM orchestration_queued_requests WHERE parent_run_id=?1 AND name='dependent'",&h.run_id),1);
    assert_eq!(
        count(
            &h,
            "SELECT COUNT(*) FROM runs WHERE id=?1 AND phase='running'",
            &h.run_id
        ),
        1
    );
    assert_eq!(h.managed.created.lock().unwrap().len(), 1);
}

#[test]
fn personal_question_answer_resumes_same_worker_then_existing_completion_flow() {
    let h = personal(false);
    let (worker, conversation) = start(&h, false);
    let question = ask(&h, &conversation);
    for now in [NOW + 3, NOW + 4] {
        end(&h, &worker, now);
    }
    waiting(&h, &worker, &question);
    let answer = h
        .service
        .person_send(
            "user-1",
            &PersonSend {
                run_id: h.run_id.clone(),
                to: "/root/writer".into(),
                kind: MessageKind::Answer,
                text: "Use option A".into(),
                re: Some(question.clone()),
                interrupt: false,
                key: "answer".into(),
            },
            NOW + 5,
        )
        .unwrap();
    h.engine.delivery_pump_pass(NOW + 6).unwrap();
    assert_eq!(count(&h,"SELECT COUNT(*) FROM orchestration_messages WHERE message_id=?1 AND resolution='answered'",&question),1);
    assert_eq!(count(&h,"SELECT COUNT(*) FROM orchestration_messages WHERE message_id=?1 AND delivered_at_ms IS NOT NULL",&answer.message.message_id),1);
    assert!(h
        .managed
        .prompts
        .lock()
        .unwrap()
        .iter()
        .any(|(id, text)| id == &conversation && text.contains("Use option A")));
    assert_eq!(end(&h, &worker, NOW + 7), TurnEndOutcome::Nudged);
    assert_eq!(end(&h, &worker, NOW + 8), TurnEndOutcome::FallbackSettled);
    assert_eq!(count(&h,"SELECT COUNT(*) FROM orchestration_worker_attempts WHERE worker_id=?1 AND generation=1 AND state='succeeded'",&worker),1);
    assert_eq!(h.managed.created.lock().unwrap().len(), 1);
}

#[test]
fn personal_question_explicit_stop_still_closes_wait_and_releases_fence() {
    let h = personal(false);
    let (worker, conversation) = start(&h, false);
    let question = ask(&h, &conversation);
    end(&h, &worker, NOW + 3);
    h.service
        .finalize(&worker, 1, Ending::Stopped("user_cancelled"), NOW + 4)
        .unwrap();
    assert_eq!(count(&h,"SELECT COUNT(*) FROM orchestration_messages WHERE message_id=?1 AND resolution='stopped'",&question),1);
    assert!(h
        .service
        .lease(&h.root_conv, LeaseAction::Status, NOW + 5)
        .unwrap()
        .holder
        .is_none());
}

#[test]
fn project_and_legacy_question_completion_keep_existing_fallback_behavior() {
    for h in [setup(), personal(true)] {
        let (worker, conversation) = start(&h, false);
        let question = ask(&h, &conversation);
        assert_eq!(end(&h, &worker, NOW + 3), TurnEndOutcome::Nudged);
        assert_eq!(end(&h, &worker, NOW + 4), TurnEndOutcome::FallbackSettled);
        assert_eq!(count(&h,"SELECT COUNT(*) FROM orchestration_messages WHERE message_id=?1 AND resolution='stopped'",&question),1);
    }
}
