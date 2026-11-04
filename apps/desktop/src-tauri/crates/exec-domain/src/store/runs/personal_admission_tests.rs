//! Personal control Runs admit Task roots without widening legacy Task authority.
use crate::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, ControlRunRequest, InterfaceMode,
    MutationCapability,
};
use crate::store::Store;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store.lock_connection().unwrap().execute_batch("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.test',1,1);
        INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
          VALUES('task',NULL,'u','Task',1,1,1,'','/tmp/personal-task','task');
        INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
          VALUES('personal','task','u','Personal','codex',1,1),('legacy','task','u','Legacy','codex',1,1);").unwrap();
    store
}

fn root<'a>(conversation_id: &'a str) -> ControlRunRequest<'a> {
    ControlRunRequest {
        user_id: "u",
        thread_id: "task",
        conversation_id,
        objective: "Investigate",
        now_ms: 1,
    }
}

#[test]
fn personal_task_root_admits_one_worker_and_reuses_its_control_run() {
    let store = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET purpose='personal' WHERE id='personal'",
            [],
        )
        .unwrap();
    assert!(!store
        .task_thread_requires_repository("u", "task", "personal")
        .unwrap());
    let first = store.ensure_control_run(root("personal")).unwrap();
    let second = store.ensure_control_run(root("personal")).unwrap();
    assert_eq!(first, second);
    let facts: (Option<String>, String, i64, i64) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT repository_id,trigger,item_budget,attempt_no FROM runs WHERE id=?1",
            [&first.run_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(facts, (None, "chat".into(), 1000, 1));
    let request = AdmitWorker {
        user_id: "u",
        thread_id: "task",
        parent_conversation_id: "personal",
        role_id: "builtin_investigator",
        role_name: "Investigator",
        mutation_capability: MutationCapability::ReadOnly,
        planner_capability: false,
        candidate_position: 0,
        interface_mode: InterfaceMode::Managed,
        harness_id: "codex",
        model_id: None,
        model_effort: None,
        title: "Inspect",
        task: "Inspect the task",
        delegation_receipt_id: None,
        limits: AdmissionLimits {
            max_active_workers: 4,
            max_active_mutation_workers: 1,
            delegation_enabled: true,
        },
        now_ms: 2,
    };
    assert!(matches!(
        store.admit_worker(&request).unwrap(),
        AdmissionOutcome::Admitted(_)
    ));
    let record = store.run("u", &first.run_id).unwrap().unwrap();
    assert!(record.repository_id.is_none());
    assert!(store.loop_status("u", &first.run_id).unwrap().is_none());
    assert!(store
        .running_run_health_for_user("u", None, 10)
        .unwrap()
        .is_empty());
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='needs_human' WHERE id=?1",
            [&first.run_id],
        )
        .unwrap();
    assert!(store.open_run_conditions("u").unwrap().is_empty());
    assert!(store.run("other", &first.run_id).unwrap().is_none());
    assert!(store
        .reseat_profile("u", &first.run_id, "personal")
        .unwrap()
        .is_none());
}

#[test]
fn legacy_task_root_cannot_allocate_control_state() {
    let store = fixture();
    assert!(store
        .task_thread_requires_repository("u", "task", "legacy")
        .unwrap());
    assert!(store.ensure_control_run(root("legacy")).is_err());
    let count: i64 = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM runs", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
}
