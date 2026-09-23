//! End-to-end proof of the reusable client against a real daemon.
//!
//! Where `tests_e2e` drives raw frames, this drives the same `client::connect`
//! API the desktop shell (M7) and CLI (M8) use, so the connect, call, and event
//! contract is proven exactly as callers will exercise it.

use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::event_sink::{EventScope, EventSink};
use exec_domain::orchestration::delegation::WorkerDelegationRequest;
use exec_domain::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};
use exec_domain::SubscriberId;

use crate::client::{connect, connect_delegated, DaemonClientError};
use crate::supervise::Shutdown;
use crate::wire::WirePrincipal;

static NEXT_SCRATCH_ID: AtomicU64 = AtomicU64::new(0);

fn scratch_root() -> PathBuf {
    let unique = NEXT_SCRATCH_ID.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "execd-client-{}-{}-{unique}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Waits until the daemon has bound its socket. The production shell (S2) waits
/// on an explicit readiness signal; a test only needs the socket connectable.
fn wait_for_socket(path: &Path) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if UnixStream::connect(path).is_ok() {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("socket never became connectable");
}

fn principal() -> WirePrincipal {
    WirePrincipal {
        user_id: "user-1".to_owned(),
        user: None,
        organization_id: None,
        organization_role: None,
    }
}

fn error_code(error: &DaemonClientError) -> String {
    match error {
        DaemonClientError::Operation(terminal) => serde_json::to_value(terminal)
            .ok()
            .and_then(|value| value["code"].as_str().map(str::to_owned))
            .unwrap_or_default(),
        DaemonClientError::Transport(message) => format!("transport:{message}"),
    }
}

fn seed_delegated_worker(store: &exec_domain::store::Store) -> (String, String) {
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
               VALUES('parent-1','thread-1','user-1','Parent','codex','generated','ready',1,1);
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at)
               VALUES('worker-1','thread-1','user-1','Worker','codex','generated','ready',1,1);",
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
            Some("worker-1"),
            None,
            2,
        )
        .unwrap();
    (admission.worker_id, admission.run_id)
}

#[test]
fn the_client_round_trips_calls_and_events() {
    let root = scratch_root();
    let daemon = crate::boot::boot(&root).expect("boot");
    let socket_path = daemon.socket_path.clone();
    let token = daemon.token.value().to_owned();
    let events: Arc<crate::wire_sink::DaemonEventSink> = daemon.services.events.clone();

    let shutdown = Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let server = thread::spawn(move || {
        crate::transport::local::serve(daemon, serve_shutdown).expect("serve");
    });

    wait_for_socket(&socket_path);
    let client = connect(&socket_path, &token, principal()).expect("client connects");
    let connection_id = client.connection_id().to_owned();
    assert!(!connection_id.is_empty());

    // A supported unary operation returns its result.
    let result = client
        .call(
            "orchestration_list_active",
            serde_json::Value::Null,
            "k1",
            5000,
        )
        .expect("supported call succeeds");
    assert!(result.is_array(), "an empty store returns an array");

    // An unsupported operation returns a typed operation failure, not a hang.
    let refusal = client
        .call("set_voice_muted", serde_json::Value::Null, "k2", 5000)
        .expect_err("unsupported operation is refused");
    assert_eq!(error_code(&refusal), "unsupported_operation");

    // A typo never reaches the wire; it fails fast at the call site.
    let unknown = client
        .call("not_a_real_operation", serde_json::Value::Null, "k3", 5000)
        .expect_err("an unknown name is rejected locally");
    assert!(matches!(unknown, DaemonClientError::Transport(_)));

    // Owner-scoped events stream to this connection through the client reader.
    let event_stream = client.take_events().expect("event receiver is available");
    client.subscribe("s1").expect("subscribe");
    events.publish(
        EventScope::Owner(SubscriberId::from_authorized_host_id(connection_id)),
        "pty-data-terminal-1",
        serde_json::json!("YWJj"),
    );
    let event = event_stream
        .recv_timeout(Duration::from_secs(3))
        .expect("an owner event arrives");
    assert_eq!(event.name, "pty-data-terminal-1");
    assert_eq!(event.payload, serde_json::json!("YWJj"));
    assert_eq!(event.delivery, "owner_stream");

    drop(client);
    shutdown.request();
    server.join().expect("server drains and returns");
}

#[test]
fn the_client_reports_an_unauthorized_channel() {
    let root = scratch_root();
    let daemon = crate::boot::boot(&root).expect("boot");
    let socket_path = daemon.socket_path.clone();

    let shutdown = Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let server = thread::spawn(move || {
        crate::transport::local::serve(daemon, serve_shutdown).expect("serve");
    });

    wait_for_socket(&socket_path);
    let outcome = connect(&socket_path, "wrong-token", principal());
    match outcome {
        Err(error) => assert_eq!(error_code(&error), "unauthorized"),
        Ok(_) => panic!("a bad token must not connect"),
    }

    shutdown.request();
    server.join().expect("server drains and returns");
}

#[test]
fn a_user_stop_scope_returns_durable_stopping_before_the_scheduler_settles_the_target() {
    let root = scratch_root();
    let daemon = crate::boot::boot(&root).expect("boot");
    let socket_path = daemon.socket_path.clone();
    let token = daemon.token.value().to_owned();
    let services = daemon.services.clone();
    let (worker_id, _) = seed_delegated_worker(services.store.as_ref());

    let shutdown = Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let server = thread::spawn(move || {
        crate::transport::local::serve(daemon, serve_shutdown).expect("serve");
    });

    wait_for_socket(&socket_path);
    let client = connect(&socket_path, &token, principal()).expect("user connects");
    let preview = client
        .call(
            "orchestration_stop_preview",
            serde_json::json!({ "worker_id": worker_id.clone() }),
            "stop-preview",
            5000,
        )
        .expect("preview succeeds");
    assert_eq!(preview["scope"], "worker");
    let tree_version = preview["treeVersion"]
        .as_str()
        .expect("preview tree version")
        .to_owned();
    let started = client
        .call(
            "orchestration_stop_scope",
            serde_json::json!({ "worker_id": worker_id.clone(), "tree_version": tree_version }),
            "stop-scope",
            5000,
        )
        .expect("stop begins");
    assert_eq!(started["created"], true);
    assert_eq!(started["operation"]["scope"], "worker");
    assert_eq!(
        services
            .store
            .worker_scope("user-1", &worker_id)
            .expect("scope lookup")
            .expect("worker scope")
            .attempt_state,
        "running"
    );
    assert_eq!(
        services
            .store
            .pending_stop_operations()
            .expect("pending operations")
            .len(),
        1,
        "the accepted command remains observable until the daemon scheduler executes it"
    );

    crate::dispatch::orchestration::wake::pump_wakes(&services);
    assert_eq!(
        services
            .store
            .worker_scope("user-1", &worker_id)
            .expect("scope lookup")
            .expect("worker scope")
            .attempt_state,
        "stopped"
    );
    assert!(services
        .store
        .pending_stop_operations()
        .expect("pending operations")
        .is_empty());

    drop(client);
    shutdown.request();
    server.join().expect("server drains and returns");
}

#[test]
fn a_delegated_client_can_inspect_only_its_own_worker() {
    let root = scratch_root();
    let daemon = crate::boot::boot(&root).expect("boot");
    let socket_path = daemon.socket_path.clone();
    let token = daemon.token.value().to_owned();
    let services = daemon.services.clone();
    let (worker_id, run_id) = seed_delegated_worker(services.store.as_ref());
    let issued = services
        .delegations
        .issuer(principal().into_verified(), None)
        .issue(WorkerDelegationRequest {
            user_id: "user-1".to_owned(),
            worker_id: worker_id.clone(),
            generation: 1,
            run_id,
            run_dir: "/tmp/exec-run-1".to_owned(),
            thread_id: "thread-1".to_owned(),
            parent_conversation_id: "parent-1".to_owned(),
            conversation_id: Some("worker-1".to_owned()),
            may_delegate: false,
        })
        .expect("issue capability");

    let shutdown = Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let server = thread::spawn(move || {
        crate::transport::local::serve(daemon, serve_shutdown).expect("serve");
    });

    wait_for_socket(&socket_path);
    let shell = connect(&socket_path, &token, principal()).expect("shell connects");
    let worker = connect_delegated(&socket_path, &issued.capability).expect("worker connects");
    let status = worker
        .call(
            "orchestration_get_thread",
            serde_json::json!({}),
            "status",
            5000,
        )
        .expect("worker status succeeds");
    assert_eq!(status["worker"]["id"], worker_id);
    assert!(status.get("workers").is_none());
    let forged = worker
        .call(
            "orchestration_stop_worker",
            serde_json::json!({ "worker_id": "another-worker" }),
            "forged-stop",
            5000,
        )
        .expect_err("a worker id in a payload cannot choose the stop target");
    assert_eq!(error_code(&forged), "unauthorized");
    for (operation, payload) in [
        (
            "orchestration_stop_preview",
            serde_json::json!({ "worker_id": worker_id.clone() }),
        ),
        (
            "orchestration_stop_scope",
            serde_json::json!({ "worker_id": worker_id.clone(), "tree_version": "forged" }),
        ),
    ] {
        let refusal = worker
            .call(operation, payload, operation, 5000)
            .expect_err("a delegated worker cannot issue a broad stop command");
        assert_eq!(error_code(&refusal), "unauthorized");
    }

    drop(worker);
    drop(shell);
    shutdown.request();
    server.join().expect("server drains and returns");
}
