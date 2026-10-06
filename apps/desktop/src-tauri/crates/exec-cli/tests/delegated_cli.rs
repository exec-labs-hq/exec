use std::process::Command;
use std::thread;

use exec_daemon::client::connect;
use exec_daemon::supervise::Shutdown;
use exec_daemon::wire::WirePrincipal;
use exec_domain::orchestration::delegation::WorkerDelegationRequest;
use exec_domain::store::orchestration::InterfaceMode;
use exec_domain::VerifiedPrincipal;

mod support;

use support::{scratch_root, seed_worker, wait_for_socket};

#[test]
fn execctl_self_aliases_reach_its_live_worker_over_the_real_daemon_socket() {
    let root = scratch_root();
    support::native_account::initialize(&root, "user-1");
    let daemon = exec_daemon::boot::boot(&root).expect("boot");
    let socket_path = daemon.socket_path.clone();
    let token = daemon.token.value().to_owned();
    let services = daemon.services.clone();
    let (worker_id, run_id) = seed_worker(
        services.store.as_ref(),
        InterfaceMode::Terminal,
        "reviewer",
        "Reviewer",
        false,
        None,
    );
    let issuer = services.delegations.issuer(
        VerifiedPrincipal {
            user_id: "user-1".to_owned(),
            organization_id: None,
            organization_role: None,
        },
        None,
    );
    let environment = issuer
        .issue(WorkerDelegationRequest {
            user_id: "user-1".to_owned(),
            worker_id: worker_id.clone(),
            generation: 1,
            run_id,
            run_dir: root.to_string_lossy().into_owned(),
            thread_id: "thread-1".to_owned(),
            parent_conversation_id: "parent-1".to_owned(),
            conversation_id: None,
            may_delegate: false,
        })
        .expect("issue capability");
    let shutdown = Shutdown::new();
    let server_shutdown = shutdown.clone();
    let server = thread::spawn(move || {
        exec_daemon::transport::local::serve(daemon, server_shutdown).expect("serve");
    });

    wait_for_socket(&socket_path);
    support::assert_wire_cannot_attest_account(&socket_path, &token);
    let shell = connect(
        &socket_path,
        &token,
        WirePrincipal {
            user_id: "user-1".to_owned(),
            user: None,
            organization_id: None,
            organization_role: None,
        },
    )
    .expect("shell connects");
    let daemon_endpoint = environment.daemon_endpoint;
    let capability = environment.capability;
    let status = Command::new(env!("CARGO_BIN_EXE_execctl"))
        .args(["delegate", "status", "--worker", "self"])
        .env_clear()
        .env("EXEC_DAEMON_ENDPOINT", &daemon_endpoint)
        .env("EXEC_DELEGATION_CAP", &capability)
        .output()
        .expect("execctl runs");
    assert!(
        status.status.success(),
        "execctl status failed: {:?}; stdout: {}; stderr: {}",
        status.status,
        String::from_utf8_lossy(&status.stdout),
        String::from_utf8_lossy(&status.stderr),
    );
    let status: serde_json::Value = serde_json::from_slice(&status.stdout).expect("status is JSON");
    assert_eq!(status["worker_id"], worker_id);

    let output = Command::new(env!("CARGO_BIN_EXE_execctl"))
        .args(["delegate", "stop", "--worker", "self"])
        .env_clear()
        .env("EXEC_DAEMON_ENDPOINT", daemon_endpoint)
        .env("EXEC_DELEGATION_CAP", capability)
        .output()
        .expect("execctl runs");
    assert!(
        output.status.success(),
        "execctl failed: {:?}",
        output.status
    );
    assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), "null");
    let scope = services
        .store
        .worker_scope("user-1", &worker_id)
        .unwrap()
        .unwrap();
    assert_eq!(scope.attempt_state, "stopped");

    drop(shell);
    shutdown.request();
    server.join().expect("server drains and returns");
}
