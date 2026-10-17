//! M9 process-boundary proof over a real pinned TLS connection.

#[path = "support/named_event.rs"]
mod named_event;
#[path = "support/native_account.rs"]
mod native_account;

use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use exec_daemon::client::{
    connect, connect_remote_delegated_test, connect_remote_test, DaemonClient, DaemonClientError,
    ReconnectingRemoteTestClient,
};
use exec_daemon::supervise::Shutdown;
use exec_daemon::transport::remote::RemoteTestHarness;
use exec_daemon::wire::WirePrincipal;
use exec_domain::orchestration::delegation::WorkerDelegationRequest;
use exec_domain::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};

fn scratch_root(label: &str) -> PathBuf {
    native_account::isolate_memory_child();
    assert!(
        std::env::var_os("EXEC_MEMORYD_BINARY").is_some(),
        "every remote fixture must isolate memory before boot"
    );
    // Keep real Unix socket paths short and free of macOS /tmp and /var aliases.
    let dir = PathBuf::from("/tmp")
        .canonicalize()
        .expect("resolve temporary directory")
        .join(format!(
            "execd-m9-{label}-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
    std::fs::create_dir_all(&dir).expect("create isolated daemon root");
    dir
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
        DaemonClientError::Operation(error) => serde_json::to_value(error)
            .ok()
            .and_then(|value| value["code"].as_str().map(str::to_owned))
            .unwrap_or_default(),
        DaemonClientError::Transport(message) => format!("transport:{message}"),
    }
}

fn wait_for_local_socket(path: &std::path::Path) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if std::os::unix::net::UnixStream::connect(path).is_ok() {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("local socket did not become connectable");
}

fn parity_script(client: &DaemonClient) -> Vec<serde_json::Value> {
    [
        ("orchestration_list_active", serde_json::Value::Null),
        (
            "orchestration_get_thread",
            serde_json::json!({ "thread_id": "not-present" }),
        ),
        ("orchestration_thread_agents", serde_json::Value::Null),
        ("orchestration_builtin_roles", serde_json::Value::Null),
    ]
    .into_iter()
    .enumerate()
    .map(|(index, (operation, payload))| {
        client
            .call(operation, payload, &format!("parity-{index}"), 5_000)
            .unwrap_or_else(|error| panic!("{operation} must succeed: {error}"))
    })
    .collect()
}

fn seed_delegated_worker(store: &exec_domain::store::Store) -> (String, String) {
    store
        .lock_connection()
        .expect("lock seed store")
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
        .expect("seed delegation records");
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
            delegation_receipt_id: None,
            limits: AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            now_ms: 1,
        })
        .expect("admit worker")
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
        .expect("bind worker attempt");
    (admission.worker_id, admission.run_id)
}

#[test]
fn transport_safe_unary_operations_have_identical_local_and_tls_results() {
    let local_root = scratch_root("local");
    native_account::initialize(&local_root, "user-1");
    let local_daemon = exec_daemon::boot::boot(&local_root).expect("boot local daemon");
    let local_socket = local_daemon.socket_path.clone();
    let local_token = local_daemon.token.value().to_owned();
    let local_shutdown = Shutdown::new();
    let local_server_shutdown = local_shutdown.clone();
    let local_server = thread::spawn(move || {
        exec_daemon::transport::local::serve(local_daemon, local_server_shutdown)
            .expect("serve local daemon");
    });
    wait_for_local_socket(&local_socket);
    let mut unattested = principal();
    unattested.user_id = "user-2".to_owned();
    let error = match connect(&local_socket, &local_token, unattested) {
        Ok(_) => panic!("an unattested local account must be refused"),
        Err(error) => error,
    };
    assert_eq!(error_code(&error), "unauthorized");
    let local = connect(&local_socket, &local_token, principal()).expect("connect local client");
    let local_results = parity_script(&local);

    let remote_root = scratch_root("remote");
    let remote_daemon = exec_daemon::boot::boot(&remote_root).expect("boot remote daemon");
    let remote = RemoteTestHarness::start(remote_daemon).expect("start test TLS listener");
    let credentials = remote.credentials_for("user-1");
    let remote_client = connect_remote_test(&credentials).expect("connect pinned test TLS client");
    let remote_results = parity_script(&remote_client);

    assert_eq!(remote_results, local_results);

    drop(remote_client);
    remote.shutdown();
    drop(local);
    local_shutdown.request();
    local_server.join().expect("local daemon drains");
}

#[test]
fn remote_test_bearer_tls_pin_and_local_only_policy_are_enforced() {
    let root = scratch_root("refusal");
    let daemon = exec_daemon::boot::boot(&root).expect("boot daemon");
    let remote = RemoteTestHarness::start(daemon).expect("start test TLS listener");
    let credentials = remote.credentials_for("user-1");

    let invalid = credentials.with_bearer_for_test("not-a-test-bearer".to_owned());
    let invalid_error = match connect_remote_test(&invalid) {
        Ok(_) => panic!("invalid bearer is refused"),
        Err(error) => error,
    };
    assert_eq!(error_code(&invalid_error), "unauthorized");

    let missing = credentials.with_bearer_for_test(String::new());
    let missing_error = match connect_remote_test(&missing) {
        Ok(_) => panic!("missing bearer is refused"),
        Err(error) => error,
    };
    assert_eq!(error_code(&missing_error), "unauthorized");

    let other = remote.credentials_for("user-2");
    let wrong_pin = credentials.with_endpoint_for_test(
        other
            .endpoint()
            .with_pinned_certificate_for_test(vec![1, 2, 3]),
    );
    assert!(
        matches!(
            connect_remote_test(&wrong_pin),
            Err(DaemonClientError::Transport(_))
        ),
        "a pinned certificate mismatch must not connect"
    );

    let client = connect_remote_test(&credentials).expect("valid remote credential connects");
    let local_only = client
        .call(
            "read_file",
            serde_json::json!({ "path": "/tmp/nope" }),
            "local-only",
            5_000,
        )
        .expect_err("filesystem work stays local-only");
    assert_eq!(error_code(&local_only), "unsupported_operation");
    let detail = match local_only {
        DaemonClientError::Operation(error) => serde_json::to_value(error)
            .expect("terminal error serializes")["detail"]["service_error"]["code"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        DaemonClientError::Transport(_) => panic!("local-only refusal is an operation result"),
    };
    assert_eq!(detail, "local_only");

    drop(client);
    remote.shutdown();
}

#[test]
fn remote_reconnect_reattaches_the_same_owner_and_never_leaks_pty_bytes() {
    let root = scratch_root("reconnect");
    let daemon = exec_daemon::boot::boot(&root).expect("boot daemon");
    let remote = RemoteTestHarness::start(daemon).expect("start test TLS listener");
    let owner_credentials = remote.credentials_for("user-1");
    let other_credentials = remote.credentials_for("user-2");
    let owner =
        ReconnectingRemoteTestClient::connect(owner_credentials.clone()).expect("connect owner");
    let owner_events = owner.take_events().expect("take owner events");
    owner.subscribe("owner-pty").expect("subscribe owner");
    let other = connect_remote_test(&other_credentials).expect("connect other");
    let other_events = other.take_events().expect("take other events");
    other.subscribe("other-pty").expect("subscribe other");

    assert!(remote.publish_owner_event_for(
        &owner_credentials,
        "pty-data-terminal-1",
        serde_json::json!("YWJj"),
    ));
    let (first, earlier_events) = named_event::receive_counting_skipped(
        &owner_events,
        "pty-data-terminal-1",
        Duration::from_secs(3),
    )
    .expect("owner receives its PTY bytes");
    assert_eq!(first.name, "pty-data-terminal-1");
    assert_eq!(first.payload, serde_json::json!("YWJj"));
    assert_eq!(first.delivery, "owner_stream");
    assert_eq!(first.subscription_id, "owner-pty");
    // Background broadcasts (loop engine health) are numbered on the same stream, so the
    // sequence must be contiguous from 1 across whatever arrived first, not exactly "1".
    assert_eq!(first.sequence, (earlier_events + 1).to_string());
    assert!(matches!(
        named_event::receive(
            &other_events,
            "pty-data-terminal-1",
            Duration::from_millis(150)
        ),
        Err(std::sync::mpsc::RecvTimeoutError::Timeout)
    ));

    owner.disconnect();
    owner.reconnect().expect("reconnect owner");
    assert!(remote.publish_owner_event_for(
        &owner_credentials,
        "pty-data-terminal-1",
        serde_json::json!("ZGVm"),
    ));
    let after_reconnect =
        named_event::receive(&owner_events, "pty-data-terminal-1", Duration::from_secs(3))
            .expect("reconnected owner receives later PTY bytes");
    assert_eq!(after_reconnect.name, "pty-data-terminal-1");
    assert_eq!(after_reconnect.delivery, "owner_stream");
    assert_eq!(after_reconnect.payload, serde_json::json!("ZGVm"));
    assert_eq!(after_reconnect.subscription_id, "owner-pty");

    drop(other);
    drop(owner);
    remote.shutdown();
}

#[test]
fn remote_bearer_and_worker_capability_must_name_the_same_principal() {
    let root = scratch_root("delegation");
    let daemon = exec_daemon::boot::boot(&root).expect("boot daemon");
    let services = daemon.services.clone();
    let (worker_id, run_id) = seed_delegated_worker(services.store.as_ref());
    let capability = services
        .delegations
        .issuer(
            exec_domain::VerifiedPrincipal {
                user_id: "user-1".to_owned(),
                organization_id: None,
                organization_role: None,
            },
            None,
        )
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
    let remote = RemoteTestHarness::start(daemon).expect("start TLS listener");
    let owner = remote.credentials_for("user-1");
    let other = remote.credentials_for("user-2");

    let worker = connect_remote_delegated_test(&owner, &capability.capability)
        .expect("matching bearer and capability connect");
    let status = worker
        .call(
            "orchestration_get_thread",
            serde_json::json!({}),
            "remote-delegated-status",
            5_000,
        )
        .expect("delegated worker may inspect only its own status");
    assert_eq!(status["worker"]["id"], worker_id);
    assert!(status.get("workers").is_none());
    let mismatch = match connect_remote_delegated_test(&other, &capability.capability) {
        Ok(_) => panic!("a bearer for another user must not authenticate this worker capability"),
        Err(error) => error,
    };
    assert_eq!(error_code(&mismatch), "unauthorized");

    drop(worker);
    remote.shutdown();
}
