use crate::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
    StopOperationCause, StopScope, StopTargetKind, WorkerLiveness, WorkerRole, STOP_PLAN_STALE,
};
use crate::store::Store;

use super::{ControlRun, ControlRunRequest};

const NOW: i64 = 1_700_000_000_000;

fn fixture() -> Store {
    let store = Store::open_in_memory().expect("in-memory store");
    store
        .lock_connection()
        .expect("store connection")
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','person@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec-root','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Control',1,1,1,'main','/tmp/exec-root');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conversation-1','thread-1','user-1','Control','codex','generated',1,1);",
        )
        .expect("fixture rows");
    store
}

fn limits() -> AdmissionLimits {
    AdmissionLimits {
        max_active_workers: 8,
        max_active_mutation_workers: 1,
        delegation_enabled: true,
    }
}

fn request<'a>(parent_conversation_id: &'a str) -> AdmitWorker<'a> {
    AdmitWorker {
        user_id: "user-1",
        thread_id: "thread-1",
        parent_conversation_id,
        role_id: "implementation",
        role_name: "Implementation",
        mutation_capability: MutationCapability::ReadOnly,
        planner_capability: false,
        candidate_position: 0,
        interface_mode: InterfaceMode::Managed,
        harness_id: "codex",
        model_id: None,
        model_effort: None,
        title: "Inspect the durable model",
        task: "Inspect the durable model.",
        exec_task_id: None,
        delegation_receipt_id: None,
        limits: limits(),
        now_ms: NOW,
    }
}

fn root(store: &Store) -> ControlRun {
    store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Coordinate the work.",
            now_ms: NOW,
        })
        .expect("control root")
}

fn admit(store: &Store, parent: &str, role: WorkerRole) -> String {
    let AdmissionOutcome::Admitted(worker) = store
        .admit_worker_under_parent(&request("conversation-1"), parent, role)
        .expect("child admission")
    else {
        panic!("child must be admitted");
    };
    worker.worker_id
}

#[test]
fn branch_preview_is_versioned_and_excludes_siblings() {
    let store = fixture();
    let root = root(&store);
    let branch = admit(&store, &root.worker_id, WorkerRole::Orchestrator);
    let branch_child = admit(&store, &branch, WorkerRole::Worker);
    let sibling = admit(&store, &root.worker_id, WorkerRole::Worker);

    let preview = store
        .stop_preview("user-1", &branch)
        .expect("branch preview");
    assert_eq!(preview.target_kind, StopTargetKind::SubOrchestrator);
    assert_eq!(preview.scope, StopScope::Branch);
    assert_eq!(preview.active_target_count, 2);
    assert_eq!(preview.active_descendant_count, 1);

    assert_eq!(
        store
            .begin_stop_operation("user-1", &branch, "a stale tree version", NOW + 1)
            .unwrap_err(),
        STOP_PLAN_STALE
    );

    let started = store
        .begin_stop_operation("user-1", &branch, &preview.tree_version, NOW + 2)
        .expect("branch stop begins");
    assert_eq!(started.operation.scope, StopScope::Branch);
    assert_eq!(
        started
            .operation
            .targets
            .iter()
            .map(|target| target.worker_id.as_str())
            .collect::<std::collections::BTreeSet<_>>(),
        std::collections::BTreeSet::from([branch.as_str(), branch_child.as_str()])
    );
    assert!(started
        .operation
        .targets
        .iter()
        .all(|target| target.worker_id != sibling));

    let repeated = store
        .begin_stop_operation("user-1", &branch, "a now-stale retry", NOW + 3)
        .expect("a repeated stop returns the durable operation");
    assert!(!repeated.created);
    assert_eq!(
        repeated.operation.operation_id,
        started.operation.operation_id
    );
    assert!(store
        .mailbox_list(&branch, None, true)
        .expect("root escalation mailbox")
        .iter()
        .any(|entry| entry.payload_text.contains("stopping at your request")));

    let refusal = match store.admit_worker_under_parent(
        &request("conversation-1"),
        &branch,
        WorkerRole::Worker,
    ) {
        Ok(_) => panic!("a stopping coordinator cannot admit a new child"),
        Err(error) => error,
    };
    assert!(refusal.contains("stopping"));

    let branch_scope = store
        .worker_scope("user-1", &branch)
        .expect("branch scope query")
        .expect("branch scope");
    assert!(store
        .settle_worker_attempt(
            &branch,
            branch_scope.generation,
            "failed",
            Some("provider_failed"),
            NOW + 4,
        )
        .expect("branch settles"));
    let pending = store.pending_stop_operations().expect("pending stops");
    assert_eq!(
        pending.len(),
        1,
        "the existing branch stop owns descendants"
    );
    assert_eq!(pending[0].operation_id, started.operation.operation_id);
}

#[test]
fn terminal_sub_orchestrator_creates_a_descendant_stop_operation() {
    let store = fixture();
    let root = root(&store);
    let branch = admit(&store, &root.worker_id, WorkerRole::Orchestrator);
    let leaf = admit(&store, &branch, WorkerRole::Worker);
    let branch_scope = store
        .worker_scope("user-1", &branch)
        .expect("scope query")
        .expect("branch scope");

    assert!(store
        .settle_worker_attempt(
            &branch,
            branch_scope.generation,
            "failed",
            Some("provider_failed"),
            NOW + 1,
        )
        .expect("branch failure settles"));

    let operations = store.pending_stop_operations().expect("pending stops");
    assert_eq!(operations.len(), 1);
    assert_eq!(operations[0].cause, StopOperationCause::CoordinatorTerminal);
    assert_eq!(operations[0].scope, StopScope::Branch);
    assert_eq!(operations[0].targets.len(), 1);
    assert_eq!(operations[0].targets[0].worker_id, leaf);
    assert!(!store
        .complete_stop_operation(&operations[0].operation_id, NOW + 2)
        .expect("live descendant keeps operation pending"));

    let leaf_scope = store
        .worker_scope("user-1", &leaf)
        .expect("leaf scope query")
        .expect("leaf scope");
    assert!(store
        .settle_worker_attempt(
            &leaf,
            leaf_scope.generation,
            "stopped",
            Some("user_stopped"),
            NOW + 3,
        )
        .expect("leaf settles"));
    assert!(store
        .complete_stop_operation(&operations[0].operation_id, NOW + 4)
        .expect("operation completes once every target is terminal"));
    let root_updates = store
        .mailbox_list(&branch, None, true)
        .expect("branch mailbox");
    assert!(root_updates.iter().any(|entry| entry
        .payload_text
        .contains("dependent work branch is stopping")));
    assert!(root_updates
        .iter()
        .any(|entry| entry.payload_text.contains("Stop complete")));
}

#[test]
fn root_preview_covers_every_active_node_in_its_run() {
    let store = fixture();
    let root = root(&store);
    let branch = admit(&store, &root.worker_id, WorkerRole::Orchestrator);
    let branch_child = admit(&store, &branch, WorkerRole::Worker);
    let sibling = admit(&store, &root.worker_id, WorkerRole::Worker);

    let preview = store
        .stop_preview("user-1", &root.worker_id)
        .expect("root preview");
    assert_eq!(preview.target_kind, StopTargetKind::RootOrchestrator);
    assert_eq!(preview.scope, StopScope::Run);
    assert_eq!(preview.active_target_count, 4);
    assert_eq!(preview.active_descendant_count, 3);

    let started = store
        .begin_stop_operation("user-1", &root.worker_id, &preview.tree_version, NOW + 1)
        .expect("run stop begins");
    assert_eq!(started.operation.scope, StopScope::Run);
    assert_eq!(
        started
            .operation
            .targets
            .iter()
            .map(|target| target.worker_id.as_str())
            .collect::<std::collections::BTreeSet<_>>(),
        std::collections::BTreeSet::from([
            root.worker_id.as_str(),
            branch.as_str(),
            branch_child.as_str(),
            sibling.as_str(),
        ])
    );
}

#[test]
fn run_view_projects_waiting_and_stopping_from_durable_control_plane_facts() {
    let store = fixture();
    let root = root(&store);
    let leaf = admit(&store, &root.worker_id, WorkerRole::Worker);
    store
        .lock_connection()
        .expect("store connection")
        .execute(
            "UPDATE conversations SET state='idle' WHERE id='conversation-1'",
            [],
        )
        .expect("root turn is idle");

    let before_stop = store
        .thread_orchestration("user-1", "thread-1", NOW + 1)
        .expect("run view")
        .expect("active run");
    let root_before_stop = before_stop
        .workers
        .iter()
        .find(|worker| worker.id == root.worker_id)
        .expect("root worker");
    assert_eq!(
        root_before_stop.liveness,
        WorkerLiveness::WaitingForChildren,
        "an idle coordinator with a live direct child waits rather than works"
    );

    let preview = store.stop_preview("user-1", &leaf).expect("leaf preview");
    store
        .begin_stop_operation("user-1", &leaf, &preview.tree_version, NOW + 2)
        .expect("durable stop intent");

    let during_stop = store
        .thread_orchestration("user-1", "thread-1", NOW + 3)
        .expect("run view")
        .expect("active run");
    let leaf_during_stop = during_stop
        .workers
        .iter()
        .find(|worker| worker.id == leaf)
        .expect("leaf worker");
    assert_eq!(
        leaf_during_stop.liveness,
        WorkerLiveness::Stopping,
        "pending target intent outranks runtime telemetry"
    );
    let root_during_stop = during_stop
        .workers
        .iter()
        .find(|worker| worker.id == root.worker_id)
        .expect("root worker");
    assert_eq!(
        root_during_stop.liveness,
        WorkerLiveness::WaitingForChildren
    );
}

#[test]
fn restart_reconciliation_leaves_no_live_descendant_of_a_stopped_root() {
    let store = fixture();
    let root = root(&store);
    let branch = admit(&store, &root.worker_id, WorkerRole::Orchestrator);
    let leaf = admit(&store, &branch, WorkerRole::Worker);

    assert_eq!(
        store
            .reconcile_orchestration_on_startup(NOW + 1)
            .expect("restart reconciliation"),
        3
    );
    for worker_id in [&root.worker_id, &branch, &leaf] {
        assert_eq!(
            store
                .worker_scope("user-1", worker_id)
                .expect("worker scope query")
                .expect("worker scope")
                .attempt_state,
            "stopped"
        );
    }
    let pending = store.pending_stop_operations().expect("pending stops");
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].scope, StopScope::Run);
    assert!(store
        .complete_stop_operation(&pending[0].operation_id, NOW + 2)
        .expect("recovered operation completes"));
}
