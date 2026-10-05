use std::fs;
use std::path::PathBuf;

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

fn temporary_worktree() -> PathBuf {
    let path = std::env::temp_dir().join(format!("exec-m8-admission-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&path).unwrap();
    path
}

fn request<'a>(
    parent_conversation_id: &'a str,
    task: &'a str,
    mutation: MutationCapability,
) -> AdmitWorker<'a> {
    AdmitWorker {
        user_id: "user-1",
        thread_id: "thread-1",
        parent_conversation_id,
        role_id: "builtin_implementer",
        role_name: "Implementer",
        mutation_capability: mutation,
        planner_capability: false,
        candidate_position: 0,
        interface_mode: InterfaceMode::Managed,
        harness_id: "codex",
        model_id: None,
        model_effort: None,
        title: "Worker label must not name the Loop",
        task,
        delegation_receipt_id: None,
        limits: AdmissionLimits {
            max_active_workers: 4,
            max_active_mutation_workers: 1,
            delegation_enabled: true,
        },
        now_ms: NOW,
    }
}

#[test]
fn free_flow_creates_no_loop() {
    let store = fixture();
    let guard = store.lock_connection().unwrap();
    let persisted: (i64, i64, i64) = guard
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM loops),
               (SELECT COUNT(*) FROM runs),
               (SELECT COUNT(*) FROM orchestration_workers)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();

    assert_eq!(persisted, (0, 0, 0));
}

#[test]
fn a_chat_creates_no_loop_row() {
    let store = fixture();
    let task = "Find every caller of the auth helper.";
    let AdmissionOutcome::Admitted(first) = store
        .admit_worker(&request("parent-1", task, MutationCapability::ReadOnly))
        .unwrap()
    else {
        panic!("the first delegation must be admitted");
    };
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
             VALUES('parent-2','thread-1','user-1','Second task','codex','generated',1,1)",
            [],
        )
        .unwrap();
    let AdmissionOutcome::Admitted(second) = store
        .admit_worker(&request("parent-2", task, MutationCapability::ReadOnly))
        .unwrap()
    else {
        panic!("the second delegation must be admitted");
    };
    let guard = store.lock_connection().unwrap();
    let loops: i64 = guard
        .query_row("SELECT COUNT(*) FROM loops", [], |row| row.get(0))
        .unwrap();
    let first_run: (Option<String>, Option<i64>, String, String, i64) = guard
        .query_row(
            "SELECT loop_id, loop_version, trigger, brief_snapshot, attempt_no
             FROM runs WHERE id = ?1",
            [&first.run_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();
    drop(guard);

    assert_eq!(loops, 0);
    assert_eq!(
        first_run,
        (None, None, "chat".to_string(), task.to_string(), 1)
    );
    assert_ne!(
        first.run_id, second.run_id,
        "each conversation has its own Run"
    );

    let AdmissionOutcome::Admitted(follow_up) = store
        .admit_worker(&request(
            "parent-1",
            "Inspect one more auth caller.",
            MutationCapability::ReadOnly,
        ))
        .unwrap()
    else {
        panic!("a follow-up delegation must be admitted");
    };
    assert_eq!(follow_up.run_id, first.run_id);
}

#[test]
fn chat_run_record_lives_under_exec_runs() {
    let store = fixture();
    let worktree = temporary_worktree();
    let worktree_path = worktree.to_string_lossy().into_owned();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path=?1 WHERE id='thread-1'",
            [&worktree_path],
        )
        .unwrap();
    let task = "Find every caller of the auth helper.";
    let AdmissionOutcome::Admitted(admission) = store
        .admit_worker(&request("parent-1", task, MutationCapability::ReadOnly))
        .unwrap()
    else {
        panic!("the first delegation must be admitted");
    };
    let record = worktree.join(format!(".exec/runs/{}/record", admission.run_id));

    assert!(!record.exists());
    store
        .materialize_run_artifacts("user-1", &admission.run_id)
        .unwrap();

    assert_eq!(
        fs::read_to_string(record.join("brief.md")).unwrap(),
        "<!-- exec-goal-brief:v1 -->\n# Find every caller of the auth helper.\n\n## Objective\n\nFind every caller of the auth helper.\n"
    );
    assert!(record.join("tasks.md").is_file());
    assert!(record.join("state.json").is_file());
    assert!(record.join("identity.json").is_file());
    assert!(record.join("journal").is_dir());
    assert!(
        !worktree.join(".exec/loops").exists(),
        "a chat Run writes no Loop directory"
    );
    let _ = fs::remove_dir_all(worktree);
}

#[test]
fn a_chat_run_admits_a_mutating_worker_without_a_loop() {
    let store = fixture();
    let outcome = store
        .admit_worker(&request(
            "parent-1",
            "Implement the reviewed change.",
            MutationCapability::Mutating,
        ))
        .unwrap();
    let guard = store.lock_connection().unwrap();
    let persisted: (i64, i64, i64) = guard
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM loops),
               (SELECT COUNT(*) FROM orchestration_workers),
               (SELECT COUNT(*) FROM worktree_write_leases)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();

    assert!(matches!(outcome, AdmissionOutcome::Admitted(_)));
    assert_eq!(persisted, (0, 1, 1));
}

#[test]
fn task_thread_refuses_before_creating_run_state() {
    let store = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) VALUES('task-thread',NULL,'user-1','',1,1,1,'','/tmp/task-thread','task');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('task-parent','task-thread','user-1','Task','codex','generated',1,1);",
        )
        .unwrap();
    let mut task_request = request(
        "task-parent",
        "Investigate the current task.",
        MutationCapability::ReadOnly,
    );
    task_request.thread_id = "task-thread";

    let outcome = store.admit_worker(&task_request).unwrap();
    let persisted: (i64, i64, i64) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM loops),
               (SELECT COUNT(*) FROM runs),
               (SELECT COUNT(*) FROM orchestration_workers)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();

    assert!(matches!(
        outcome,
        AdmissionOutcome::Refused(AdmissionRefusal::RunRequiresRepository)
    ));
    assert_eq!(persisted, (0, 0, 0));
}
