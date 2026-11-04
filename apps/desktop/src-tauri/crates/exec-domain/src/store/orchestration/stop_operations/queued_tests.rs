use rusqlite::params;

use crate::orchestration::types::WorkerRole;
use crate::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, ControlRunRequest, InterfaceMode,
    MutationCapability, StopScope, STOP_OPERATION_STALE,
};
use crate::store::Store;

pub(super) const NOW: i64 = 1_700_000_000_000;

pub(super) fn fixture() -> (Store, String, String) {
    let store = Store::open_in_memory().expect("store");
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@x.io',1,1),('user-2','b@x.io',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec-root','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Control',1,1,1,'main','/tmp/exec-root');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conversation-1','thread-1','user-1','Control','codex','generated',1,1);",
        )
        .unwrap();
    let root = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Coordinate.",
            now_ms: NOW,
        })
        .unwrap();
    (store, root.run_id, root.worker_id)
}

pub(super) fn admit_running(store: &Store, parent: &str, role: WorkerRole) -> String {
    let request = AdmitWorker {
        user_id: "user-1",
        thread_id: "thread-1",
        parent_conversation_id: "conversation-1",
        role_id: "implementation",
        role_name: "Implementation",
        mutation_capability: MutationCapability::ReadOnly,
        planner_capability: false,
        candidate_position: 0,
        interface_mode: InterfaceMode::Managed,
        harness_id: "codex",
        model_id: None,
        model_effort: None,
        title: "Work",
        task: "Work.",
        delegation_receipt_id: None,
        limits: AdmissionLimits {
            max_active_workers: 8,
            max_active_mutation_workers: 1,
            delegation_enabled: true,
        },
        now_ms: NOW,
    };
    let AdmissionOutcome::Admitted(worker) = store
        .admit_worker_under_parent(&request, parent, role)
        .unwrap()
    else {
        panic!("admitted");
    };
    worker.worker_id
}

pub(super) fn enqueue(store: &Store, id: &str, run_id: &str, parent: &str) {
    let role = serde_json::json!({"v":1,"source":"builtin","roleId":"builtin_investigator","slug":"investigator","name":"Investigator","summary":"Inspect","instructions":"Inspect","mutation":"read_only","isolation":"shared","planner":false,"canDelegate":false,"candidates":[{"position":0,"mode":"managed","agent":"codex","model":null}]}).to_string();
    store.lock_connection().unwrap().execute(
        "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,created_at_ms,parent_worker_id,parent_run_id,name,depends_on_json,role_snapshot_json)
         VALUES(?1,'user-1','thread-1','conversation-1','builtin_investigator','Inspect','Inspect',?2,?3,?4,?1,'[]',?5)",
        params![id, NOW, parent, run_id, role],
    ).unwrap();
}

pub(super) fn queue_count(store: &Store) -> i64 {
    store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM orchestration_queued_requests",
            [],
            |r| r.get(0),
        )
        .unwrap()
}

pub(super) fn worker_state(store: &Store, id: &str) -> Option<String> {
    store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state FROM orchestration_workers WHERE id=?1",
            [id],
            |r| r.get(0),
        )
        .ok()
}

#[test]
fn queued_stop_settles_the_same_worker_once_and_repeats_idempotently() {
    let (store, run, root) = fixture();
    enqueue(&store, "w_q1", &run, &root);
    let preview = store
        .stop_preview("user-1", "queued_w_q1")
        .expect("queued preview");
    assert_eq!(
        (preview.scope, preview.active_target_count),
        (StopScope::Worker, 1)
    );
    let started = store
        .begin_stop_operation("user-1", "queued_w_q1", &preview.tree_version, NOW + 1)
        .expect("queued stop");
    assert!(started.created);
    assert_eq!(started.operation.state, "completed");
    assert_eq!(started.operation.targets[0].worker_id, "w_q1");
    assert_eq!(queue_count(&store), 0);
    assert_eq!(worker_state(&store, "w_q1").as_deref(), Some("stopped"));
    let again = store
        .begin_stop_operation("user-1", "queued_w_q1", &preview.tree_version, NOW + 2)
        .expect("duplicate stop");
    assert!(!again.created);
    assert_eq!(again.operation.operation_id, started.operation.operation_id);
    assert!(store.pending_stop_operations().unwrap().is_empty());
    let workers: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM orchestration_workers WHERE id='w_q1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(workers, 1);
}

#[test]
fn another_account_cannot_preview_or_stop_queued_work() {
    let (store, run, root) = fixture();
    enqueue(&store, "w_q1", &run, &root);
    assert!(store.stop_preview("user-2", "queued_w_q1").is_err());
    assert!(store.stop_preview("user-2", "w_q1").is_err());
    assert!(store
        .begin_stop_operation("user-2", "queued_w_q1", "x", NOW)
        .is_err());
    assert_eq!(queue_count(&store), 1);
}

#[test]
fn branch_stop_cancels_queued_children_below_it() {
    let (store, run, root) = fixture();
    let branch = admit_running(&store, &root, WorkerRole::Orchestrator);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET path='/root/branch' WHERE id=?1",
            [&branch],
        )
        .unwrap();
    let sibling_queue = "w_other";
    enqueue(&store, "w_below", &run, &branch);
    enqueue(&store, sibling_queue, &run, &root);
    let preview = store.stop_preview("user-1", &branch).unwrap();
    store
        .begin_stop_operation("user-1", &branch, &preview.tree_version, NOW + 1)
        .unwrap();
    assert_eq!(worker_state(&store, "w_below").as_deref(), Some("stopped"));
    assert_eq!(
        queue_count(&store),
        1,
        "a sibling's queued item is untouched"
    );
}

use crate::orchestration::delegate::DispatchPolicy;
use crate::store::orchestration::message_fixture::swarm;

fn policy() -> DispatchPolicy {
    DispatchPolicy {
        rsi_swarm_enabled: true,
        machine_running_ceiling: 44,
        loaded_sessions: Some(Vec::new()),
    }
}

fn enqueue_after(store: &Store, id: &str, run_id: &str, parent: &str, deps: &str) {
    enqueue(store, id, run_id, parent);
    store.lock_connection().unwrap().execute(
        "UPDATE orchestration_queued_requests SET depends_on_json=?2,item_key=?3 WHERE queue_id=?1",
        params![id, deps, format!("{:0<64}", id)],
    ).unwrap();
}

#[test]
fn real_promotion_makes_old_preview_stale_and_alias_refresh_canonical() {
    let f = swarm();
    enqueue_after(&f.store, "w_q1", &f.run_id, &f.root.id, "[]");
    let old = f.store.stop_preview("user-1", "queued_w_q1").unwrap();
    f.store
        .orchestration_dispatch(&f.run_id, &policy(), NOW + 1)
        .unwrap();
    assert_eq!(worker_state(&f.store, "w_q1").as_deref(), Some("starting"));
    assert_eq!(
        f.store
            .begin_stop_operation("user-1", "queued_w_q1", &old.tree_version, NOW + 2)
            .unwrap_err(),
        STOP_OPERATION_STALE
    );
    assert!(f.store.pending_stop_operations().unwrap().is_empty());
    assert_eq!(worker_state(&f.store, "w_q1").as_deref(), Some("starting"));
    let fresh = f.store.stop_preview("user-1", "queued_w_q1").unwrap();
    assert_eq!(fresh.worker_id, "w_q1");
    assert_eq!(
        fresh.active_descendant_count, 0,
        "the alias is the target, not a descendant"
    );
    let started = f
        .store
        .begin_stop_operation("user-1", &fresh.worker_id, &fresh.tree_version, NOW + 3)
        .unwrap();
    assert_eq!(started.operation.targets[0].worker_id, "w_q1");
    let db = f.store.lock_connection().unwrap();
    let violations = db
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .query_map([], |_| Ok(()))
        .unwrap()
        .count();
    assert_eq!(violations, 0);
}

#[test]
fn stopped_prerequisite_fails_its_queued_dependent_and_keeps_the_record() {
    let f = swarm();
    enqueue_after(&f.store, "w_pre", &f.run_id, &f.root.id, "[]");
    enqueue_after(&f.store, "w_dep", &f.run_id, &f.root.id, "[\"w_pre\"]");
    let preview = f.store.stop_preview("user-1", "queued_w_pre").unwrap();
    f.store
        .begin_stop_operation("user-1", "queued_w_pre", &preview.tree_version, NOW + 1)
        .unwrap();
    let item_key: Option<String> = f
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT item_key FROM orchestration_workers WHERE id='w_pre'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        item_key.as_deref(),
        Some(format!("{:0<64}", "w_pre").as_str()),
        "the stopped record keeps its key, so budget is not refunded"
    );
    let decisions = f
        .store
        .orchestration_dispatch(&f.run_id, &policy(), NOW + 2)
        .unwrap();
    assert!(decisions.iter().any(|d| matches!(d,
        crate::orchestration::dispatcher::Decision::Fail { queue_id, code }
        if queue_id == "w_dep" && code.code() == "dependency_failed")));
    assert_eq!(worker_state(&f.store, "w_dep").as_deref(), Some("failed"));
    assert_eq!(worker_state(&f.store, "w_pre").as_deref(), Some("stopped"));
    assert_eq!(queue_count(&f.store), 0);
}
