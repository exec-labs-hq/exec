use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};

pub mod native_account;

pub fn assert_wire_cannot_attest_account(socket: &Path, token: &str) {
    let result = exec_daemon::client::connect(
        socket,
        token,
        exec_daemon::wire::WirePrincipal {
            user_id: "unattested-user".into(),
            user: None,
            organization_id: None,
            organization_role: None,
        },
    );
    match result {
        Err(exec_daemon::client::DaemonClientError::Operation(error)) => {
            assert_eq!(
                serde_json::to_value(error.code).unwrap(),
                serde_json::json!("unauthorized")
            );
        }
        _ => panic!("wire authentication must not attest an arbitrary account"),
    }
}

pub fn scratch_root() -> PathBuf {
    // Unix socket addresses have a small kernel-defined pathname limit. Keep
    // this isolated root deliberately short rather than relying on a long
    // per-user temporary directory.
    let root = PathBuf::from("/tmp")
        .canonicalize()
        .expect("resolve the short temporary directory without symlink ancestors")
        .join(format!("ec-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&root).unwrap();
    root
}

pub fn wait_for_socket(path: &Path) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if std::os::unix::net::UnixStream::connect(path).is_ok() {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("socket never became connectable");
}

pub fn seed_worker(
    store: &exec_domain::store::Store,
    interface_mode: InterfaceMode,
    role_id: &str,
    role_name: &str,
    planner_capability: bool,
    conversation_id: Option<&str>,
) -> (String, String) {
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','user@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Thread',1,1,1,'main','/tmp/exec');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at)
               VALUES('parent-1','thread-1','user-1','Parent','codex','generated','ready',1,1);",
        )
        .unwrap();
    let AdmissionOutcome::Admitted(admission) = store
        .admit_worker(&AdmitWorker {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "parent-1",
            role_id,
            role_name,
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability,
            candidate_position: 0,
            interface_mode,
            harness_id: "codex",
            model_id: None,
            model_effort: None,
            title: "Inspect",
            task: "Inspect the change.",
            delegation_receipt_id: None,
            limits: AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            now_ms: 1,
        })
        .unwrap()
    else {
        panic!("fixture worker must be admitted");
    };
    store
        .bind_worker_attempt(
            &admission.worker_id,
            admission.generation,
            conversation_id,
            conversation_id.is_none().then_some("slot-1"),
            2,
        )
        .unwrap();
    (admission.worker_id, admission.run_id)
}
