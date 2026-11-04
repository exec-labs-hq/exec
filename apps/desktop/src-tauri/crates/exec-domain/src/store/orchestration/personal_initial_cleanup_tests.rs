//! Initial startup with unconfirmed native teardown retains its exact durable fence.
use crate::orchestration::types::OrchestrationAccess;
use crate::store::ledger::{AppendItem, ContentOrigin, ItemKind, ItemSource};
use crate::store::mcp_capabilities::CapabilityGrant;
use crate::store::orchestration::message_fixture::{Swarm, NOW};
use crate::store::orchestration::send_fixture::{bound_swarm, conversation_of};
use crate::store::orchestration::{
    acquire_lease, InitialPromptFailure, StopOperationCause, StopScope,
};

fn fixture(personal: bool) -> Swarm {
    let s = bound_swarm();
    let child = conversation_of(&s, &s.a);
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
        db.execute(
            "UPDATE orchestration_worker_attempts SET may_have_mutated=1 WHERE worker_id=?1",
            [&s.a.id],
        )
        .unwrap();
        acquire_lease(&db, "thread-1", &s.a.id, 1, NOW).unwrap();
    }
    s.store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            &child,
            &CapabilityGrant {
                run_id: Some(s.run_id.clone()),
                orchestration: OrchestrationAccess::Member,
                deadline_at_ms: NOW + 60_000,
            },
            NOW,
        )
        .unwrap();
    s
}

fn fail(s: &Swarm, worker: &str, generation: i64, child: &str, user: &str) -> Result<bool, String> {
    s.store.fail_initial_worker_prompt(InitialPromptFailure {
        worker_id: worker,
        generation,
        run_id: &s.run_id,
        failure_code: "startup_cleanup_pending",
        now_ms: NOW + 1,
        item: AppendItem {
            id: "initial-error",
            conversation_id: child,
            user_id: user,
            source: ItemSource::Host,
            kind: ItemKind::Error,
            native_event_id: Some("initial-error"),
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::SystemGenerated,
            rights_basis: "exec_generated",
            text_content: Some("Could not start"),
            payload_json: None,
            now: NOW / 1000,
        },
    })
}

fn snapshot(s: &Swarm) -> (String, String, Option<String>, i64, i64, bool) {
    s.store.lock_connection().unwrap().query_row(
        "SELECT child.state,attempt.state,attempt.failure_code,
          (SELECT COUNT(*) FROM worktree_write_leases WHERE holder_worker_id=worker.id AND holder_generation=1),
          (SELECT COUNT(*) FROM conversation_items WHERE conversation_id=child.id AND kind='error'),
          cap.revoked_at_ms IS NOT NULL
         FROM orchestration_workers worker JOIN orchestration_worker_attempts attempt ON attempt.worker_id=worker.id
         JOIN conversations child ON child.id=attempt.child_conversation_id
         JOIN mcp_conversation_capabilities cap ON cap.conversation_id=child.id
         WHERE worker.id=?1 AND attempt.generation=1", [&s.a.id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
    ).unwrap()
}

#[test]
fn personal_initial_cleanup_unconfirmed_close_retains_fence_until_exact_confirmed_stop() {
    let s = fixture(true);
    let child = conversation_of(&s, &s.a);
    assert!(fail(&s, &s.a.id, 1, &child, "user-1").unwrap());
    let state = snapshot(&s);
    assert_eq!(
        (
            state.0.as_str(),
            state.1.as_str(),
            state.2.as_deref(),
            state.3,
            state.4,
            state.5
        ),
        (
            "failed",
            "failed",
            Some("quiescence_unconfirmed"),
            1,
            1,
            true
        )
    );
    let stops = s.store.pending_stop_operations().unwrap();
    assert_eq!(stops.len(), 1);
    let op = &stops[0];
    assert_eq!(
        (
            &op.run_id,
            &op.target_worker_id,
            op.target_generation,
            op.scope,
            op.cause
        ),
        (
            &s.run_id,
            &s.a.id,
            1,
            StopScope::Worker,
            StopOperationCause::CoordinatorTerminal
        )
    );
    assert_eq!(op.targets.len(), 1);
    assert_eq!(
        (
            &op.targets[0].worker_id,
            op.targets[0].generation,
            op.targets[0].may_have_mutated
        ),
        (&s.a.id, 1, true)
    );
    assert!(!s
        .store
        .complete_stop_operation(&op.operation_id, NOW + 2)
        .unwrap());
    assert!(!fail(&s, &s.a.id, 1, &child, "user-1").unwrap());
    assert_eq!(snapshot(&s), state);
    s.store
        .set_conversation_state(
            "user-1",
            &child,
            crate::store::ledger::ConversationState::Closed,
            NOW / 1000,
        )
        .unwrap();
    assert!(s
        .store
        .settle_confirmed_worker_stop(&s.a.id, 1, NOW + 3)
        .unwrap());
    let after = snapshot(&s);
    assert_eq!(
        (after.1.as_str(), after.2.as_deref(), after.3, after.4),
        ("failed", Some("quiescence_unconfirmed"), 0, 1)
    );
    assert!(s
        .store
        .complete_stop_operation(&op.operation_id, NOW + 4)
        .unwrap());
}

#[test]
fn personal_initial_cleanup_target_insert_failure_rolls_back_all_failure_effects() {
    let s = fixture(true);
    let before = snapshot(&s);
    s.store.lock_connection().unwrap().execute_batch(
        "CREATE TRIGGER reject_initial_cleanup BEFORE INSERT ON orchestration_stop_operation_targets
         BEGIN SELECT RAISE(ABORT,'injected cleanup target failure'); END;").unwrap();
    assert!(fail(&s, &s.a.id, 1, &conversation_of(&s, &s.a), "user-1").is_err());
    assert_eq!(snapshot(&s), before);
    assert!(s.store.pending_stop_operations().unwrap().is_empty());
}

#[test]
fn personal_initial_cleanup_stale_or_foreign_binding_changes_nothing() {
    let s = fixture(true);
    let before = snapshot(&s);
    let child = conversation_of(&s, &s.a);
    for (worker, generation, conversation, user) in [
        (s.a.id.as_str(), 2, child.as_str(), "user-1"),
        (s.a.id.as_str(), 1, child.as_str(), "other-user"),
        (s.a.id.as_str(), 1, "conversation-1", "user-1"),
        (s.root.id.as_str(), 1, child.as_str(), "user-1"),
    ] {
        assert!(!fail(&s, worker, generation, conversation, user).unwrap());
        assert_eq!(snapshot(&s), before);
    }
    assert!(s.store.pending_stop_operations().unwrap().is_empty());
}

#[test]
fn personal_initial_cleanup_project_and_confirmed_closed_keep_ordinary_failure() {
    for (personal, closed) in [(false, false), (true, true)] {
        let s = fixture(personal);
        let child = conversation_of(&s, &s.a);
        if closed {
            s.exec(
                "UPDATE conversations SET state='closed' WHERE id=?1",
                [&child],
            );
        }
        assert!(fail(&s, &s.a.id, 1, &child, "user-1").unwrap());
        let state = snapshot(&s);
        assert_eq!(
            (state.1.as_str(), state.2.as_deref(), state.3, state.5),
            ("failed", Some("startup_cleanup_pending"), 0, true)
        );
        assert!(s.store.pending_stop_operations().unwrap().is_empty());
    }
}

#[test]
fn personal_initial_cleanup_subcoordinator_keeps_existing_descendant_cancellation() {
    let s = fixture(true);
    s.exec(
        "UPDATE orchestration_workers SET role='orchestrator',planner=1 WHERE id=?1",
        [&s.a.id],
    );
    assert!(fail(&s, &s.a.id, 1, &conversation_of(&s, &s.a), "user-1").unwrap());
    let stops = s.store.pending_stop_operations().unwrap();
    assert_eq!(stops.len(), 1);
    assert_eq!(stops[0].scope, StopScope::Branch);
    assert!(stops[0].targets.iter().any(|t| t.worker_id == s.a.id));
    assert!(stops[0].targets.iter().any(|t| t.worker_id == s.leaf.id));
    assert_eq!(stops[0].target_count, stops[0].targets.len() as i64);
    assert_eq!(snapshot(&s).3, 1);
}

#[test]
fn personal_initial_cleanup_readonly_without_lease_stays_pending_until_physical_close() {
    let s = fixture(true);
    s.exec(
        "DELETE FROM worktree_write_leases WHERE holder_worker_id=?1",
        [&s.a.id],
    );
    s.exec(
        "UPDATE orchestration_worker_attempts SET may_have_mutated=0 WHERE worker_id=?1",
        [&s.a.id],
    );
    let child = conversation_of(&s, &s.a);
    assert!(fail(&s, &s.a.id, 1, &child, "user-1").unwrap());
    let stops = s.store.pending_stop_operations().unwrap();
    assert_eq!(stops.len(), 1);
    assert!(
        !s.store
            .complete_stop_operation(&stops[0].operation_id, NOW + 2)
            .unwrap(),
        "an unconfirmed close must retain cleanup even when this worker never held a write lease"
    );
    s.store
        .set_conversation_state(
            "user-1",
            &child,
            crate::store::ledger::ConversationState::Closed,
            NOW / 1000,
        )
        .unwrap();
    s.store
        .settle_confirmed_worker_stop(&s.a.id, 1, NOW + 3)
        .unwrap();
    assert!(s
        .store
        .complete_stop_operation(&stops[0].operation_id, NOW + 4)
        .unwrap());
    assert_eq!(snapshot(&s).2.as_deref(), Some("quiescence_unconfirmed"));
}

#[test]
fn personal_initial_cleanup_project_unquiesced_completion_keeps_existing_policy() {
    let s = fixture(false);
    s.exec(
        "DELETE FROM worktree_write_leases WHERE holder_worker_id=?1",
        [&s.a.id],
    );
    let preview = s.store.stop_preview("user-1", &s.a.id).unwrap();
    let op = s
        .store
        .begin_stop_operation("user-1", &s.a.id, &preview.tree_version, NOW)
        .unwrap()
        .operation;
    assert!(s
        .store
        .fail_unquiesced_worker_attempt(&s.a.id, 1, NOW + 1)
        .unwrap());
    assert!(s
        .store
        .complete_stop_operation(&op.operation_id, NOW + 2)
        .unwrap());
}

#[path = "personal_initial_cleanup_branch_tests.rs"]
mod branch;
