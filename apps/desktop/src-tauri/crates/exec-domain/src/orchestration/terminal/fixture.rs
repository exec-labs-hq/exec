use std::sync::Arc;

use crate::store::Store;
use crate::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};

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
            exec_task_id: None,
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
