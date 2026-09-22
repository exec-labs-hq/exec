use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine;
use exec_domain::orchestration::delegation::WorkerDelegationRequest;
use exec_domain::store::orchestration::{
    Admission, AdmissionLimits, AdmissionOutcome, AdmitWorker, ControlRunRequest,
    FileChannelWorker, InterfaceMode, MutationCapability, WorkerRole,
};
use exec_domain::VerifiedPrincipal;
use serde_json::json;

use super::super::envelope::RequestEnvelope;
use crate::boot::Daemon;
use crate::delegation::sign_file_request_for_test;

static NEXT_FIXTURE_ID: AtomicU64 = AtomicU64::new(0);

pub(super) struct Fixture {
    pub(super) daemon: Daemon,
    pub(super) primary: FileChannelWorker,
    pub(super) secondary: FileChannelWorker,
    pub(super) primary_directory: PathBuf,
    pub(super) secondary_directory: PathBuf,
    pub(super) primary_capability: String,
    pub(super) control_worker_id: String,
}

fn principal() -> VerifiedPrincipal {
    VerifiedPrincipal {
        user_id: "user-1".to_string(),
        organization_id: None,
        organization_role: None,
    }
}

fn fixture_root() -> PathBuf {
    let id = NEXT_FIXTURE_ID.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!("execd-file-channel-{}-{id}", std::process::id()));
    fs::create_dir_all(&root).expect("create fixture root");
    root
}

fn admission_request<'a>() -> AdmitWorker<'a> {
    AdmitWorker {
        user_id: "user-1",
        thread_id: "thread-1",
        parent_conversation_id: "conversation-1",
        role_id: "reviewer",
        role_name: "Reviewer",
        mutation_capability: MutationCapability::ReadOnly,
        planner_capability: false,
        candidate_position: 0,
        interface_mode: InterfaceMode::Managed,
        harness_id: "codex",
        model_id: None,
        model_effort: None,
        title: "Review durable state",
        task: "Review durable state.",
        exec_task_id: None,
        delegation_receipt_id: None,
        limits: AdmissionLimits {
            // High enough that the per-run bound never masks the machine
            // ceiling the stress test is actually probing.
            max_active_workers: 128,
            max_active_mutation_workers: 1,
            delegation_enabled: true,
        },
        now_ms: 1,
    }
}

fn admit_child(daemon: &Daemon, parent_worker_id: &str) -> FileChannelWorker {
    admit_under(daemon, parent_worker_id, WorkerRole::Worker)
}

/// Admit a child of any role under `parent_worker_id` and return its live,
/// durable identity. Used by the stress test to grow a wide, deep tree.
pub(super) fn admit_under(
    daemon: &Daemon,
    parent_worker_id: &str,
    role: WorkerRole,
) -> FileChannelWorker {
    let AdmissionOutcome::Admitted(Admission {
        run_id,
        worker_id,
        generation,
        ..
    }) = daemon
        .services
        .store
        .admit_worker_under_parent(&admission_request(), parent_worker_id, role)
        .expect("admit child")
    else {
        panic!("fixture child must be admitted");
    };
    daemon
        .services
        .store
        .live_file_channel_worker(&run_id, &worker_id)
        .expect("look up child")
        .filter(|worker| worker.generation == generation)
        .expect("child must be live")
}

/// Prepare a worker's outbox/inbox folder and issue its per-worker signing
/// capability, so the stress test can produce authentic signed requests.
pub(super) fn prepare_and_authorize(daemon: &Daemon, worker: &FileChannelWorker) -> (PathBuf, String) {
    let directory = prepare_directory(daemon, worker);
    let environment = daemon
        .services
        .delegations
        .file_worker_environment(
            daemon.services.store.as_ref(),
            principal(),
            WorkerDelegationRequest {
                user_id: worker.user_id.clone(),
                worker_id: worker.worker_id.clone(),
                generation: worker.generation,
                run_id: worker.run_id.clone(),
                run_dir: directory.to_string_lossy().into_owned(),
                thread_id: worker.thread_id.clone(),
                parent_conversation_id: "conversation-1".to_string(),
                conversation_id: None,
                may_delegate: matches!(worker.role, WorkerRole::Orchestrator),
            },
        )
        .expect("issue file capability");
    (directory, environment.capability)
}

fn prepare_directory(daemon: &Daemon, worker: &FileChannelWorker) -> PathBuf {
    daemon
        .services
        .store
        .prepare_file_channel_worker_directory(&worker.user_id, &worker.run_id, &worker.worker_id)
        .expect("prepare worker directory")
        .into()
}

pub(super) fn fixture() -> Fixture {
    let root = fixture_root();
    let worktree = root.join("worktree");
    fs::create_dir_all(&worktree).expect("create fixture worktree");
    let daemon = crate::boot::boot(&root).expect("boot daemon");
    let worktree_path = worktree.to_string_lossy().into_owned();
    {
        let connection = daemon
            .services
            .store
            .lock_connection()
            .expect("fixture database");
        connection
            .execute(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES(?1,?2,?3,?4)",
                ("user-1", "person@example.com", 1_i64, 1_i64),
            )
            .expect("fixture user");
        connection
            .execute(
                "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                (
                    "repo-1",
                    "user-1",
                    "Exec",
                    "local",
                    worktree_path.as_str(),
                    "main",
                    1_i64,
                    1_i64,
                ),
            )
            .expect("fixture repository");
        connection
            .execute(
                "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                (
                    "thread-1",
                    "repo-1",
                    "user-1",
                    "Control",
                    1_i64,
                    1_i64,
                    1_i64,
                    "main",
                    worktree_path.as_str(),
                ),
            )
            .expect("fixture thread");
        connection
            .execute(
                "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                (
                    "conversation-1",
                    "thread-1",
                    "user-1",
                    "Control",
                    "codex",
                    "generated",
                    "ready",
                    1_i64,
                    1_i64,
                ),
            )
            .expect("fixture conversation");
    }
    let control = daemon
        .services
        .store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Coordinate durable tests.",
            now_ms: 1,
        })
        .expect("control root");
    let primary = admit_child(&daemon, &control.worker_id);
    let secondary = admit_child(&daemon, &control.worker_id);
    let primary_directory = prepare_directory(&daemon, &primary);
    let secondary_directory = prepare_directory(&daemon, &secondary);
    let environment = daemon
        .services
        .delegations
        .file_worker_environment(
            daemon.services.store.as_ref(),
            principal(),
            WorkerDelegationRequest {
                user_id: primary.user_id.clone(),
                worker_id: primary.worker_id.clone(),
                generation: primary.generation,
                run_id: primary.run_id.clone(),
                run_dir: primary_directory.to_string_lossy().into_owned(),
                thread_id: primary.thread_id.clone(),
                parent_conversation_id: "conversation-1".to_string(),
                conversation_id: None,
                may_delegate: false,
            },
        )
        .expect("issue file capability");
    Fixture {
        daemon,
        primary,
        secondary,
        primary_directory,
        secondary_directory,
        primary_capability: environment.capability,
        control_worker_id: control.worker_id,
    }
}

pub(super) fn signed_report(
    capability: &str,
    worker: &FileChannelWorker,
    generation: i64,
    request_id: &str,
) -> Vec<u8> {
    let mut request = json!({
        "schema": "exec.request/1",
        "id": request_id,
        "run": worker.run_id,
        "worker": worker.worker_id,
        "generation": generation,
        "op": "orchestration_report_worker",
        "args": {
            "worker_id": worker.worker_id,
            "generation": generation,
            "summary": "The review is complete.",
            "request_id": "report-inner-1",
            "kind": "progress",
        },
        "createdAt": "2026-09-21T17:08:20.000Z",
        "nonce": "nonce-1",
        "sig": "",
    });
    let unsigned = serde_json::to_vec(&request).expect("serialize unsigned request");
    let envelope = RequestEnvelope::parse(&unsigned).expect("parse unsigned request");
    let signature = sign_file_request_for_test(
        capability,
        &worker.run_id,
        &worker.worker_id,
        generation,
        &envelope.canonical_bytes(),
    );
    request["sig"] = json!(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(signature));
    serde_json::to_vec(&request).expect("serialize signed request")
}

pub(super) fn write_request(directory: &Path, request_id: &str, body: &[u8]) -> PathBuf {
    let path = directory.join("outbox").join(format!("{request_id}.json"));
    fs::write(&path, body).expect("write outbox request");
    path
}

pub(super) fn report_count(daemon: &Daemon, worker: &FileChannelWorker) -> i64 {
    daemon
        .services
        .store
        .lock_connection()
        .expect("store connection")
        .query_row(
            "SELECT COUNT(*) FROM orchestration_worker_reports
             WHERE worker_id=?1 AND generation=?2",
            (worker.worker_id.as_str(), worker.generation),
            |row| row.get(0),
        )
        .expect("report count")
}
