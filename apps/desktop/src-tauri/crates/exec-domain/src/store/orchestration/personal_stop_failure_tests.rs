//! A typed initial-delivery refusal must not race a physically closed personal Stop.
use crate::orchestration::types::OrchestrationAccess;
use crate::store::ledger::{AppendItem, ContentOrigin, ConversationState, ItemKind, ItemSource};
use crate::store::mcp_capabilities::CapabilityGrant;
use crate::store::orchestration::message_fixture::{swarm, Swarm, NOW};
use crate::store::orchestration::InitialPromptFailure;

fn closed_child(personal: bool) -> Swarm {
    let s = swarm();
    {
        let db = s.store.lock_connection().unwrap();
        if personal {
            db.execute_batch(
                "UPDATE threads SET kind='task',repository_id=NULL,branch='';
                UPDATE runs SET repository_id=NULL;
                UPDATE conversations SET purpose='personal' WHERE id='conversation-1';",
            )
            .unwrap();
        }
        db.execute_batch(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
            VALUES('child','thread-1','user-1','Child','codex',1,1);",
        )
        .unwrap();
        db.execute("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,
            interface_mode,harness_id,state,may_have_mutated) VALUES(?1,1,0,'managed','codex','admitting',0)", [&s.a.id]).unwrap();
    }
    s.store
        .bind_worker_attempt(&s.a.id, 1, Some("child"), None, NOW)
        .unwrap();
    s.store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "child",
            &CapabilityGrant {
                run_id: Some(s.run_id.clone()),
                orchestration: OrchestrationAccess::Member,
                deadline_at_ms: NOW + 60_000,
            },
            NOW,
        )
        .unwrap();
    // The real legacy close helper publishes this state after exact native ACK,
    // before orchestration::stop_worker commits the attempt's stopped state.
    s.store
        .set_conversation_state("user-1", "child", ConversationState::Closed, NOW / 1000)
        .unwrap();
    assert!(s.store.pending_stop_operations().unwrap().is_empty());
    s
}

fn fail(s: &Swarm, code: &str) -> bool {
    s.store
        .fail_initial_worker_prompt(InitialPromptFailure {
            worker_id: &s.a.id,
            generation: 1,
            run_id: &s.run_id,
            failure_code: code,
            now_ms: NOW + 2,
            item: AppendItem {
                id: "initial-failure",
                conversation_id: "child",
                user_id: "user-1",
                source: ItemSource::Host,
                kind: ItemKind::Error,
                native_event_id: Some("initial-failure"),
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::SystemGenerated,
                rights_basis: "exec_generated",
                text_content: Some("Could not start"),
                payload_json: None,
                now: NOW / 1000,
            },
        })
        .unwrap()
}

fn state(s: &Swarm) -> (String, String, Option<String>, i64, bool) {
    s.store.lock_connection().unwrap().query_row(
        "SELECT child.state,attempt.state,attempt.failure_code,
          (SELECT COUNT(*) FROM conversation_items WHERE conversation_id=child.id AND kind='error'),
          cap.revoked_at_ms IS NOT NULL
         FROM orchestration_worker_attempts attempt JOIN conversations child ON child.id=attempt.child_conversation_id
         JOIN mcp_conversation_capabilities cap ON cap.conversation_id=child.id WHERE attempt.worker_id=?1 AND attempt.generation=1",
        [&s.a.id], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)),
    ).unwrap()
}

#[test]
fn personal_stop_failure_typed_closed_denial_waits_for_actual_stop_settlement() {
    let s = closed_child(true);
    let before = state(&s);
    assert!(
        !fail(&s, "worker_stop_owned"),
        "typed Stop denial must not publish an unrelated startup failure"
    );
    assert_eq!(state(&s), before);
    assert!(s
        .store
        .settle_confirmed_worker_stop(&s.a.id, 1, NOW + 3)
        .unwrap());
    let after = state(&s);
    assert_eq!(
        (&after.0, &after.1, after.2.as_deref(), after.3),
        (&"closed".into(), &"stopped".into(), Some("user_stopped"), 0)
    );
}

#[test]
fn personal_stop_failure_ordinary_failure_on_closed_child_is_not_suppressed() {
    let s = closed_child(true);
    assert!(fail(&s, "prompt_delivery_failed"));
    let actual = state(&s);
    assert_eq!(
        (actual.0, actual.1, actual.2.as_deref(), actual.3, actual.4),
        (
            "failed".into(),
            "failed".into(),
            Some("prompt_delivery_failed"),
            1,
            true
        )
    );
}

#[test]
fn personal_stop_failure_project_closed_child_keeps_existing_failure_behavior() {
    let s = closed_child(false);
    assert!(fail(&s, "worker_stop_owned"));
    assert_eq!(state(&s).1, "failed");
}

#[test]
fn personal_stop_failure_typed_refusal_without_closed_child_is_not_suppressed() {
    let s = closed_child(true);
    s.store
        .set_conversation_state("user-1", "child", ConversationState::Ready, NOW / 1000)
        .unwrap();
    assert!(fail(&s, "worker_stop_owned"));
    assert_eq!(state(&s).1, "failed");
}

#[test]
fn personal_stop_failure_typed_closed_scope_rejects_wrong_identity_and_tombstones() {
    let s = closed_child(true);
    let db = s.store.lock_connection().unwrap();
    for (worker, generation, child, run, user) in [
        (s.a.id.as_str(), 2, "child", s.run_id.as_str(), "user-1"),
        (
            s.a.id.as_str(),
            1,
            "another-child",
            s.run_id.as_str(),
            "user-1",
        ),
        (s.a.id.as_str(), 1, "child", "another-run", "user-1"),
        (s.a.id.as_str(), 1, "child", s.run_id.as_str(), "other-user"),
        (s.root.id.as_str(), 1, "child", s.run_id.as_str(), "user-1"),
    ] {
        assert!(!super::owns(
            &db,
            worker,
            generation,
            child,
            run,
            user,
            "worker_stop_owned"
        )
        .unwrap());
    }
    for column in ["deleted_at", "archived_at"] {
        db.execute(
            &format!("UPDATE conversations SET {column}=1 WHERE id='child'"),
            [],
        )
        .unwrap();
        assert!(!super::owns(
            &db,
            &s.a.id,
            1,
            "child",
            &s.run_id,
            "user-1",
            "worker_stop_owned"
        )
        .unwrap());
        db.execute(
            &format!("UPDATE conversations SET {column}=NULL WHERE id='child'"),
            [],
        )
        .unwrap();
    }
}
