use rusqlite::params;

use crate::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};
use crate::store::test_support::store_with_conversation;

const NOW: i64 = 1_700_000_000_000;

#[test]
fn settling_a_worker_synchronizes_state_and_status_state() {
    let store = store_with_conversation();
    let AdmissionOutcome::Admitted(admission) = store
        .admit_worker(&AdmitWorker {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "conversation-1",
            role_id: "reviewer",
            role_name: "Reviewer",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Managed,
            harness_id: "codex",
            model_id: None,
            model_effort: None,
            title: "Inspect",
            task: "Inspect the change.",
            exec_task_id: None,
            delegation_receipt_id: None,
            limits: AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            now_ms: NOW,
        })
        .expect("worker admission")
    else {
        panic!("worker admission was refused");
    };
    store
        .lock_connection()
        .expect("store")
        .execute(
            "UPDATE orchestration_workers SET status_state='working' WHERE id=?1",
            [&admission.worker_id],
        )
        .expect("seed stale status");

    assert!(store
        .settle_worker_attempt(
            &admission.worker_id,
            admission.generation,
            "stopped",
            Some("user_stopped"),
            NOW + 1,
        )
        .expect("worker settles"));

    let (state, status, updated_at): (String, String, i64) = store
        .lock_connection()
        .expect("store")
        .query_row(
            "SELECT state,status_state,status_updated_at_ms
             FROM orchestration_workers WHERE id=?1",
            [&admission.worker_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .expect("worker state");
    assert_eq!(state, "stopped");
    assert_eq!(status, "stopped");
    assert_eq!(updated_at, NOW + 1);
}

#[test]
fn cancelling_a_parent_conversation_settles_its_active_workers() {
    let store = store_with_conversation();
    let AdmissionOutcome::Admitted(admission) = store
        .admit_worker(&AdmitWorker {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "conversation-1",
            role_id: "reviewer",
            role_name: "Reviewer",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Managed,
            harness_id: "codex",
            model_id: None,
            model_effort: None,
            title: "Inspect",
            task: "Inspect the change.",
            exec_task_id: None,
            delegation_receipt_id: None,
            limits: AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            now_ms: NOW,
        })
        .expect("worker admission")
    else {
        panic!("worker admission was refused");
    };
    store
        .bind_worker_attempt(
            &admission.worker_id,
            admission.generation,
            Some("conversation-1"),
            None,
            NOW,
        )
        .expect("worker attempt binds");

    let settled = store
        .settle_active_workers_for_conversation("user-1", "conversation-1", NOW + 1)
        .expect("parent cancellation settles workers");
    assert_eq!(
        settled,
        vec![super::SettledConversationWorker {
            worker_id: admission.worker_id.clone(),
            generation: admission.generation,
        }]
    );

    let state: String = store
        .lock_connection()
        .expect("store")
        .query_row(
            "SELECT state FROM orchestration_worker_attempts
             WHERE worker_id=?1 AND generation=?2",
            params![admission.worker_id, admission.generation],
            |row| row.get(0),
        )
        .expect("attempt state");
    assert_eq!(state, "stopped");
}
