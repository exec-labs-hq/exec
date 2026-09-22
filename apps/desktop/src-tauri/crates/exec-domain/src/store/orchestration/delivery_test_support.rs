use super::*;
use crate::store::Store;

pub(super) const NOW: i64 = 1_700_000_000_000;

pub(super) fn fixture() -> (Store, Admission) {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','a@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/x','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','T',1,1,1,'b','/tmp/x');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('parent-1','thread-1','user-1','T','codex','generated',1,1);",
        )
        .unwrap();
    let AdmissionOutcome::Admitted(admission) = store
        .admit_worker(&AdmitWorker {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "parent-1",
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
        .unwrap()
    else {
        panic!("fixture worker must be admitted");
    };
    (store, admission)
}

pub(super) fn report<'a>(
    admission: &'a Admission,
    request_id: &'a str,
    summary: &'a str,
    kind: ReportKind,
) -> ReportInput<'a> {
    ReportInput {
        worker_id: &admission.worker_id,
        generation: admission.generation,
        request_id,
        summary,
        kind,
        artifacts_json: "[]",
    }
}
