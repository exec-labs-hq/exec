use std::path::PathBuf;
use std::time::{Duration, Instant};

use super::*;
use crate::execution_context::{PrincipalProvider, VerifiedPrincipal};
use crate::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};
use crate::{NullEventSink, SystemClock};

const NOW: i64 = 1_700_000_000_000;

struct NoPrincipal;

impl PrincipalProvider for NoPrincipal {
    fn current_principal(&self) -> Option<VerifiedPrincipal> {
        None
    }
}

fn bound_terminal_attempt() -> (Arc<Store>, String, String) {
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
            harness_id: "terminal:curated:antigravity",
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

#[test]
fn a_killed_worker_pty_persists_one_failed_terminal_state() {
    let (store, worker_id, user_id) = bound_terminal_attempt();
    let context = AppContext::new(
        Arc::new(NoPrincipal),
        Arc::new(NullEventSink),
        Arc::new(SystemClock),
    );
    let manager = PtyManager::new();
    let supervisor = Arc::new(Mutex::new(Supervisor::with_started_at(
        store.clone(),
        worker_id.clone(),
        1,
        "terminal:curated:antigravity".into(),
        "thread-1".into(),
        context.clock().now_millis(),
    )));
    supervisor
        .lock()
        .expect("supervisor lock")
        .on_started(context.clock().now_millis())
        .expect("runtime start persists");
    let observer = WorkerPtyObserver {
        supervisor,
        manager: manager.clone(),
        pty_id: "pty-1".into(),
        events: context.events(),
        thread_id: "thread-1".into(),
        delegation_issuer: None,
        worker_id: worker_id.clone(),
        generation: 1,
    };
    spawn_pty(
        &context,
        SubscriberId::from_authorized_host_id("test-window".into()),
        "pty-1".into(),
        "thread-1".into(),
        user_id.clone(),
        PathBuf::from("/tmp"),
        DEFAULT_COLS,
        DEFAULT_ROWS,
        PtyLaunch::agent(
            PathBuf::from("/bin/sh"),
            vec!["-c".into(), "kill -TERM $$".into()],
        ),
        &manager,
        Some(Box::new(observer)),
    )
    .expect("PTY starts");

    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let scope = store
            .worker_scope(&user_id, &worker_id)
            .expect("worker scope")
            .expect("worker remains readable");
        if scope.attempt_state != "running" {
            assert_eq!(scope.attempt_state, "failed");
            let run = store
                .thread_orchestration(&user_id, "thread-1", NOW)
                .expect("orchestration read")
                .expect("terminal worker run");
            assert_eq!(
                run.workers[0].liveness,
                crate::store::orchestration::WorkerLiveness::Failed
            );
            let events = store
                .terminal_runtime_events(&user_id, &worker_id, 1)
                .expect("runtime event read");
            assert_eq!(
                events.last().map(|event| event.event.type_),
                Some(crate::harness_host::protocol::HarnessRuntimeEventType::RuntimeError)
            );
            return;
        }
        assert!(
            Instant::now() < deadline,
            "killed PTY did not settle its worker"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn an_output_persistence_fault_retires_the_live_pty() {
    let (store, worker_id, user_id) = bound_terminal_attempt();
    let context = AppContext::new(
        Arc::new(NoPrincipal),
        Arc::new(NullEventSink),
        Arc::new(SystemClock),
    );
    let manager = PtyManager::new();
    let supervisor = Arc::new(Mutex::new(Supervisor::with_started_at(
        store.clone(),
        worker_id.clone(),
        1,
        "terminal:curated:antigravity".into(),
        "thread-1".into(),
        context.clock().now_millis(),
    )));
    supervisor
        .lock()
        .expect("supervisor lock")
        .on_started(context.clock().now_millis())
        .expect("runtime start persists");
    spawn_pty(
        &context,
        SubscriberId::from_authorized_host_id("test-window".into()),
        "pty-1".into(),
        "thread-1".into(),
        user_id,
        PathBuf::from("/tmp"),
        DEFAULT_COLS,
        DEFAULT_ROWS,
        PtyLaunch::agent(
            PathBuf::from("/bin/sh"),
            vec!["-c".into(), "sleep 30".into()],
        ),
        &manager,
        None,
    )
    .expect("PTY starts");
    store
        .lock_connection()
        .expect("store lock")
        .execute_batch("DROP TABLE orchestration_terminal_runtime_events")
        .expect("fault injection");

    let mut observer = WorkerPtyObserver {
        supervisor,
        manager: manager.clone(),
        pty_id: "pty-1".into(),
        events: context.events(),
        thread_id: "thread-1".into(),
        delegation_issuer: None,
        worker_id,
        generation: 1,
    };
    observer.on_output("still working", context.clock().now_millis());

    let deadline = Instant::now() + Duration::from_secs(3);
    while manager.is_live("pty-1") && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(
        !manager.is_live("pty-1"),
        "terminal output fault left a live PTY"
    );
}
