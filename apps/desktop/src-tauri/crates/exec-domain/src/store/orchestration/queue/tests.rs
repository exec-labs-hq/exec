//! Queue behavior: idempotency, cause-based cancellation, and the
//! guarantee that waiting alone never destroys work.

use super::*;
use crate::orchestration::delegation_policy::QUEUE_STALE_AFTER_MS;
use crate::orchestration::eligibility::queue_is_stale;

const NOW: i64 = 1_700_000_000_000;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','E','local','/tmp/x','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','T',1,1,1,'b','/tmp/x');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('parent-1','thread-1','user-1','T','codex','generated',1,1);",
        )
        .unwrap();
    store
}

fn request<'a>(key: Option<&'a str>, now: i64) -> QueueEnqueue<'a> {
    QueueEnqueue {
        user_id: "user-1",
        thread_id: "thread-1",
        parent_conversation_id: "parent-1",
        role_id: "builtin_reviewer",
        task: "Inspect.",
        title: "Inspect",
        requested_agent_id: None,
        idempotency_key: key,
        exec_task_id: None,
        delegation_receipt_id: None,
        parent_worker_id: None,
        tree_role: None,
        now_ms: now,
    }
}

fn enqueue(store: &Store, key: Option<&str>, now: i64) -> String {
    store.queue_enqueue(&request(key, now)).unwrap()
}

#[test]
fn duplicate_start_key_returns_one_worker() {
    let store = fixture();
    // Idempotency references the worker it created, so seed one.
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,origin,created_at_ms,updated_at_ms) VALUES('goal-1','user-1','','repo-1','goal-1','EXE-1','T','chat',1,1);
             INSERT INTO runs(id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms) VALUES('run-1','goal-1','user-1','','repo-1',1,'chat','thread-1','parent-1','running','Do work.',3600,1,1,1);
             INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms) VALUES('worker-a','run-1','r','R',0,'read_only','T','Do work.','active',1,1,1);",
        )
        .unwrap();
    assert!(store.idempotency_lookup("key-1").unwrap().is_none());
    assert!(store
        .idempotency_claim("key-1", "worker-a", NOW)
        .unwrap()
        .is_none());
    assert_eq!(
        store.idempotency_lookup("key-1").unwrap().as_deref(),
        Some("worker-a")
    );
    // A concurrent duplicate reports the winner instead of starting again.
    assert_eq!(
        store
            .idempotency_claim("key-1", "worker-b", NOW)
            .unwrap()
            .as_deref(),
        Some("worker-a")
    );
}

#[test]
fn duplicate_enqueue_key_returns_one_row() {
    let store = fixture();
    let first = enqueue(&store, Some("start-1"), NOW);
    assert_eq!(enqueue(&store, Some("start-1"), NOW + 1), first);
    assert_eq!(store.queue_due(10).unwrap().len(), 1);
    assert!(store.queue_remove(&first).unwrap());
    assert!(store.queue_due(10).unwrap().is_empty());
}

#[test]
fn an_ancient_request_still_waits_and_is_only_reported_as_stale() {
    // The regression this guards: a 24h deadline used to convert this row
    // into a failed worker. A multi-week plan depends on it surviving.
    let store = fixture();
    enqueue(&store, None, NOW);
    let a_month_later = NOW + 30 * QUEUE_STALE_AFTER_MS;

    let rows = store.queue_due(10).unwrap();
    assert_eq!(rows.len(), 1, "the request must still be waiting");
    assert!(queue_is_stale(rows[0].age_ms(a_month_later)));
    assert!(!queue_is_stale(rows[0].age_ms(NOW)));

    // Nothing in the store expires it, no matter how much time passed.
    assert_eq!(store.queue_due(10).unwrap().len(), 1);
}

#[test]
fn cancelling_a_thread_settles_every_waiting_request_with_the_cause() {
    let store = fixture();
    enqueue(&store, Some("a"), NOW);
    enqueue(&store, Some("b"), NOW + 1);
    let cancelled = store
        .cancel_queued_requests_for_thread(
            "user-1",
            "thread-1",
            "run_stopped",
            &|_| Some("Reviewer".to_string()),
            NOW + 2,
        )
        .unwrap();
    assert_eq!(cancelled.len(), 2);
    assert!(store.queue_due(10).unwrap().is_empty());

    let scope = store
        .worker_scope("user-1", &cancelled[0])
        .unwrap()
        .expect("cancelled worker");
    assert_eq!(scope.attempt_state, "failed");
    let entries = store.mailbox_list(&cancelled[0], Some(1), true).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].kind, "terminal");
}

#[test]
fn cancelling_one_row_leaves_other_threads_untouched() {
    let store = fixture();
    let keep = enqueue(&store, Some("keep"), NOW);
    let drop_it = enqueue(&store, Some("drop"), NOW + 1);
    let worker = store
        .cancel_queued_row(
            &drop_it,
            "role_removed",
            &|_| Some("Reviewer".to_string()),
            NOW + 2,
        )
        .unwrap();
    assert!(worker.is_some());
    let remaining = store.queue_due(10).unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].queue_id, keep);
}

#[test]
fn a_queued_request_carries_its_plan_task_through_to_the_worker() {
    let store = fixture();
    let mut enqueue_request = request(Some("task-linked"), NOW);
    enqueue_request.exec_task_id = Some("01-schema");
    store.queue_enqueue(&enqueue_request).unwrap();

    let rows = store.queue_due(10).unwrap();
    assert_eq!(rows[0].exec_task_id.as_deref(), Some("01-schema"));

    // The link must survive cancellation, or the board loses the row that
    // explains why a plan task never progressed.
    let cancelled = store
        .cancel_queued_requests_for_thread(
            "user-1",
            "thread-1",
            "run_stopped",
            &|_| Some("Reviewer".to_string()),
            NOW + 1,
        )
        .unwrap();
    let linked: Option<String> = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT exec_task_id FROM orchestration_workers WHERE id = ?1",
            params![cancelled[0]],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(linked.as_deref(), Some("01-schema"));
}

#[test]
fn a_queued_child_retains_its_direct_parent_and_role() {
    let store = fixture();
    let root = store
        .ensure_control_run(super::super::ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "parent-1",
            objective: "Coordinate the review.",
            now_ms: NOW,
        })
        .unwrap();
    let mut queued = request(Some("tree-queued"), NOW + 1);
    queued.parent_worker_id = Some(&root.worker_id);
    queued.tree_role = Some(WorkerRole::Orchestrator);
    store.queue_enqueue(&queued).unwrap();

    let due = store.queue_due(1).unwrap();
    assert_eq!(
        due[0].parent_worker_id.as_deref(),
        Some(root.worker_id.as_str())
    );
    assert_eq!(due[0].tree_role, Some(WorkerRole::Orchestrator));

    let run = store
        .thread_orchestration("user-1", "thread-1", NOW + 2)
        .unwrap()
        .unwrap();
    let queued_view = run
        .workers
        .iter()
        .find(|worker| worker.id.starts_with("queued_"))
        .unwrap();
    assert_eq!(
        queued_view.parent_worker_id.as_deref(),
        Some(root.worker_id.as_str())
    );
    assert_eq!(queued_view.role, WorkerRole::Orchestrator);

    let malformed = QueueEnqueue {
        tree_role: Some(WorkerRole::Worker),
        parent_worker_id: None,
        ..request(None, NOW + 3)
    };
    assert!(store.queue_enqueue(&malformed).is_err());
}

#[test]
fn queued_delegation_receipt_tracks_the_same_request_until_settlement() {
    let store = fixture();
    let receipt = store
        .create_delegation_receipt(&super::super::types::DelegationReceiptRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "parent-1",
            role_id: "builtin_reviewer",
            task: "Review the queued request.",
            idempotency_key: Some("queue-receipt"),
            now_ms: NOW,
        })
        .unwrap()
        .receipt;
    let mut enqueue_request = request(Some("queue-receipt"), NOW);
    enqueue_request.delegation_receipt_id = Some(&receipt.id);
    let queue_id = store.queue_enqueue(&enqueue_request).unwrap();
    let queued = store
        .thread_orchestration("user-1", "thread-1", NOW)
        .unwrap()
        .unwrap();
    assert_eq!(
        queued.receipts[0].state,
        super::super::types::DelegationReceiptState::Queued
    );
    assert_eq!(
        queued.receipts[0].queue_id.as_deref(),
        Some(queue_id.as_str())
    );

    store
        .cancel_queued_requests_for_thread(
            "user-1",
            "thread-1",
            "run_stopped",
            &|_| Some("Reviewer".to_string()),
            NOW + 1,
        )
        .unwrap();
    let settled = store
        .thread_orchestration("user-1", "thread-1", NOW)
        .unwrap()
        .unwrap();
    assert_eq!(
        settled.receipts[0].state,
        super::super::types::DelegationReceiptState::Settled
    );
    assert!(settled.receipts[0].worker_id.is_some());
}

#[test]
fn capacity_gate_uses_the_shared_admission_counts() {
    let store = fixture();
    let limits = AdmissionLimits {
        max_active_workers: 1,
        max_active_mutation_workers: 1,
        delegation_enabled: true,
    };
    assert!(store
        .queue_capacity_ok("user-1", "thread-1", false, limits)
        .unwrap());
}
