use super::super::Store;
use super::{
    AdmissionLimits, AdmissionOutcome, AdmissionRefusal, AdmitWorker, InterfaceMode,
    MutationCapability,
};

const NOW: i64 = 1_700_000_000_000;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','Exec','local','/tmp/x','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','Auth refactor',1,1,1,'feature/auth','/tmp/x-thread');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('parent-1','thread-1','user-1','Auth refactor','codex','generated',1,1);",
        )
        .unwrap();
    store
}

fn admit(store: &Store) -> AdmissionOutcome {
    admit_for(store, "thread-1", "parent-1").unwrap()
}

fn admit_for(
    store: &Store,
    thread_id: &str,
    parent_conversation_id: &str,
) -> Result<AdmissionOutcome, String> {
    store.admit_worker(&AdmitWorker {
        user_id: "user-1",
        thread_id,
        parent_conversation_id,
        role_id: "role_test",
        role_name: "Tester",
        mutation_capability: MutationCapability::ReadOnly,
        planner_capability: false,
        candidate_position: 0,
        interface_mode: InterfaceMode::Managed,
        harness_id: "codex",
        model_id: None,
        model_effort: None,
        title: "Find the callers",
        task: "Find every caller of the auth helper.",
        exec_task_id: None,
        delegation_receipt_id: None,
        limits: AdmissionLimits {
            max_active_workers: 4,
            max_active_mutation_workers: 1,
            delegation_enabled: true,
        },
        now_ms: NOW,
    })
}

#[test]
fn repository_admission_creates_and_reuses_an_orgless_chat_goal() {
    let store = fixture();
    let AdmissionOutcome::Admitted(first) = admit(&store) else {
        panic!("the first worker must be admitted");
    };
    let AdmissionOutcome::Admitted(second) = admit(&store) else {
        panic!("the second worker must reuse the live Run");
    };

    let guard = store.lock_connection().unwrap();
    let (goal_id, goal_organization_id, run_organization_id, title, objective, brief, limit): (
        String,
        String,
        String,
        String,
        String,
        String,
        i64,
    ) = guard
        .query_row(
            "SELECT goal.id, goal.organization_id, run.organization_id,
                    goal.title, goal.objective, run.brief_snapshot, run.max_run_seconds
             FROM runs AS run
             JOIN goals AS goal ON goal.id = run.goal_id
             WHERE run.id = ?1",
            [&first.run_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .unwrap();
    let goal_count: i64 = guard
        .query_row(
            "SELECT COUNT(*) FROM goals WHERE id = ?1",
            [&goal_id],
            |row| row.get(0),
        )
        .unwrap();

    assert_eq!(first.run_id, second.run_id);
    assert_eq!(goal_organization_id, "");
    assert_eq!(run_organization_id, "");
    assert_eq!(title, "Find the callers");
    assert_eq!(objective, "Find every caller of the auth helper.");
    assert_eq!(brief, "Find every caller of the auth helper.");
    assert_eq!(limit, 3_600);
    assert_eq!(goal_count, 1);
}

#[test]
fn task_thread_admission_refuses_without_creating_a_goal_run_or_worker() {
    let store = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) VALUES('task-thread',NULL,'user-1','',1,1,1,'','/tmp/task-thread','task');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('task-parent','task-thread','user-1','Task','codex','generated',1,1);",
        )
        .unwrap();

    let AdmissionOutcome::Refused(reason) =
        admit_for(&store, "task-thread", "task-parent").unwrap()
    else {
        panic!("a task thread cannot start a Goal-backed worker");
    };
    let error = crate::orchestration::support::refusal_error(reason);

    assert_eq!(reason, AdmissionRefusal::GoalRequiresRepository);
    assert_eq!(error.code, "goal_requires_repository");
    assert_eq!(error.message, "Open a repository to delegate this work.");
    assert!(!error.retryable);

    let guard = store.lock_connection().unwrap();
    let persisted: (i64, i64, i64) = guard
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM goals),
               (SELECT COUNT(*) FROM runs),
               (SELECT COUNT(*) FROM orchestration_workers)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(persisted, (0, 0, 0));
}

#[test]
fn admission_rejects_a_cross_thread_parent_without_reusing_a_run() {
    let store = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-2','repo-1','user-1','Other work',1,1,1,'feature/other','/tmp/x-other');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('parent-2','thread-2','user-1','Other work','codex','generated',1,1);",
        )
        .unwrap();
    let AdmissionOutcome::Admitted(first) = admit(&store) else {
        panic!("the first worker must be admitted");
    };

    assert!(admit_for(&store, "thread-2", "parent-1").is_err());
    let guard = store.lock_connection().unwrap();
    let goals_after_refusal: i64 = guard
        .query_row("SELECT COUNT(*) FROM goals", [], |row| row.get(0))
        .unwrap();
    let runs_after_refusal: i64 = guard
        .query_row("SELECT COUNT(*) FROM runs", [], |row| row.get(0))
        .unwrap();
    drop(guard);

    let AdmissionOutcome::Admitted(second) = admit_for(&store, "thread-2", "parent-2").unwrap()
    else {
        panic!("a matching parent must be admitted on its own thread");
    };

    assert_eq!(goals_after_refusal, 1);
    assert_eq!(runs_after_refusal, 1);
    assert_ne!(first.run_id, second.run_id);
}

#[test]
fn acknowledgement_uses_the_current_attempt_outcome() {
    let store = fixture();
    let AdmissionOutcome::Admitted(first) = admit(&store) else {
        panic!("the first worker must be admitted");
    };
    store
        .settle_worker_attempt(&first.worker_id, 1, "failed", Some("initial_failure"), NOW)
        .unwrap();
    let AdmissionOutcome::Admitted(retry) = store
        .admit_retry(
            "user-1",
            &first.worker_id,
            1,
            InterfaceMode::Managed,
            "codex",
            None,
            None,
            AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            NOW + 1,
        )
        .unwrap()
    else {
        panic!("a settled worker must be retried");
    };
    store
        .settle_worker_attempt(
            &retry.worker_id,
            retry.generation,
            "succeeded",
            None,
            NOW + 2,
        )
        .unwrap();

    assert!(store
        .acknowledge_run("user-1", &first.run_id, NOW + 3)
        .unwrap());
    let outcome: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT outcome FROM runs WHERE id = ?1",
            [&first.run_id],
            |row| row.get(0),
        )
        .unwrap();

    assert_eq!(outcome, "succeeded");
}
