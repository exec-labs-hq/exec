use std::sync::Arc;

use crate::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

pub(super) fn started_terminal_attempt() -> (Arc<Store>, String, String) {
    let store = Arc::new(Store::open_in_memory().expect("in-memory store"));
    {
        let guard = store.lock_connection().expect("store lock");
        guard
            .execute_batch(
                "INSERT INTO users(id, email, updated_at, last_seen_at)
                   VALUES('user-1', 'a@example.com', 1, 1);
                 INSERT INTO repositories(id, user_id, name, origin, path, base_branch,
                                          created_at, updated_at)
                   VALUES('repo-1', 'user-1', 'Exec', 'local', '/tmp/x', 'main', 1, 1);
                 INSERT INTO threads(id, repository_id, user_id, title, last_active,
                                     created_at, updated_at, branch, worktree_path)
                   VALUES('thread-1', 'repo-1', 'user-1', 'Task', 1, 1, 1,
                          'feature/task', '/tmp/x-thread');
                 INSERT INTO conversations(id, thread_id, user_id, title, harness_id,
                                           title_source, created_at, updated_at)
                   VALUES('parent-1', 'thread-1', 'user-1', 'Task', 'codex',
                          'generated', 1, 1);",
            )
            .expect("fixture rows");
    }
    let AdmissionOutcome::Admitted(admission) = store
        .admit_worker(&AdmitWorker {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "parent-1",
            role_id: "role-test",
            role_name: "Tester",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Terminal,
            harness_id: "terminal:curated:codex",
            model_id: None,
            model_effort: None,
            title: "Task",
            task: "Finish the task.",
            delegation_receipt_id: None,
            limits: AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            now_ms: NOW,
        })
        .expect("terminal worker admission")
    else {
        panic!("terminal worker must be admitted");
    };
    store
        .bind_worker_attempt(
            &admission.worker_id,
            admission.generation,
            None,
            Some("pty-1"),
            NOW,
        )
        .expect("terminal worker bind");
    (store, admission.worker_id, "user-1".to_string())
}

pub(super) fn started_swarm_terminal_attempt() -> (Arc<Store>, String, String, String) {
    let (store, worker_id, user_id) = started_terminal_attempt();
    let run_id: String = {
        let guard = store.lock_connection().expect("store lock");
        let run_id: String = guard
            .query_row(
                "SELECT run_id FROM orchestration_workers WHERE id = ?1",
                rusqlite::params![worker_id],
                |row| row.get(0),
            )
            .expect("worker run_id");
        guard
            .execute(
                "INSERT INTO orchestration_workers(
                   id, run_id, parent_worker_id, path, name, role, role_id, role_name,
                   planner, mutation_capability, title, task, state,
                   current_generation, created_at_ms, updated_at_ms
                 ) VALUES (
                   'root-worker', ?1, NULL, '/root', 'root', 'orchestrator', 'orchestrator', 'Orchestrator',
                   1, 'read_only', 'Root', 'Coordinate',
                   'active', 1, ?2, ?2
                 )",
                rusqlite::params![run_id, NOW],
            )
            .expect("insert root worker");
        guard
            .execute(
                "UPDATE orchestration_workers
                 SET parent_worker_id = 'root-worker', path = '/root/tester', name = 'tester'
                 WHERE id = ?1",
                rusqlite::params![worker_id],
            )
            .expect("link swarm terminal worker to root");
        run_id
    };
    (store, run_id, worker_id, user_id)
}
