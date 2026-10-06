use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use exec_daemon::capabilities::DaemonCloudGateway;
use exec_daemon::client::{connect_with, ConnectionOptions, CredentialResponder, CredentialResult};
use exec_daemon::supervise::Shutdown;
use exec_daemon::wire::{WireCredential, WirePrincipal};
use exec_domain::cloud_api::CloudApiClient;
use exec_domain::orchestration::delegation::WorkerDelegationRequest;
use exec_domain::store::orchestration::{ControlRunRequest, InterfaceMode};
use exec_domain::VerifiedPrincipal;

mod support;

use support::{scratch_root, seed_worker, wait_for_socket};

struct TestCredentialResponder;

impl CredentialResponder for TestCredentialResponder {
    fn credential(&self, _min_validity_ms: i64) -> CredentialResult {
        CredentialResult::Available(WireCredential {
            bearer: "test-credential".to_owned(),
            expires_at_ms: i64::MAX,
        })
    }
}

/// A cloud stub that serves every orchestration read the start path makes.
///
/// It routes by path and keeps serving until the test drops it. An earlier
/// version accepted exactly one connection and asserted it was the settings
/// request, so the moment production code gained a second cloud read the
/// suite failed on the fixture rather than on the behavior under test.
fn start_settings_server() -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind settings server");
    listener
        .set_nonblocking(true)
        .expect("make settings server nonblocking");
    let address = listener.local_addr().expect("read settings server address");
    let server = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut served_settings = false;
        loop {
            if Instant::now() >= deadline {
                assert!(served_settings, "settings request was never made");
                return;
            }
            let mut stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10));
                    continue;
                }
                Err(_) => return,
            };
            // Read the whole request header before routing. A single
            // non-blocking read could return a partial line (or WouldBlock)
            // under load and misroute the path to "{}", which used to make
            // this test flaky with a spurious no_eligible_agent. Blocking with
            // a bounded timeout and reading until the header terminator is
            // deterministic regardless of how the request is segmented.
            stream.set_nonblocking(false).ok();
            stream.set_read_timeout(Some(Duration::from_secs(2))).ok();
            let mut buffer = Vec::new();
            let mut chunk = [0_u8; 1024];
            loop {
                match stream.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(read) => {
                        buffer.extend_from_slice(&chunk[..read]);
                        if buffer.windows(4).any(|window| window == b"\r\n\r\n")
                            || buffer.len() > 16 * 1024
                        {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            if buffer.is_empty() {
                continue;
            }
            let request = String::from_utf8_lossy(&buffer);
            let request = request.as_ref();
            let body = if request.contains("/orchestration/settings ") {
                served_settings = true;
                r#"{"maxActiveWorkers":4,"maxActiveMutationWorkers":1,"openTabsInBackground":true,"delegationEnabled":true}"#
            } else if request.contains("/orchestration/builtin-role-routes") {
                // Pin the reviewer's route for this test instead of inheriting
                // whichever agent the product currently ships as its default.
                // The first candidate is deliberately unavailable, so the run
                // also proves managed-route fallback to the second.
                r#"{"routes":[{"roleId":"builtin_reviewer","candidates":[
                     {"position":0,"interfaceMode":"managed","harnessId":"codex","modelId":null,"modelEffort":null},
                     {"position":1,"interfaceMode":"managed","harnessId":"pi","modelId":null,"modelEffort":null}
                   ]}]}"#
            } else if request.contains("/orchestration/roles") {
                r#"{"roles":[]}"#
            } else {
                "{}"
            };
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len(),
            );
        }
    });
    (format!("http://{address}"), server)
}

fn fake_pi_executable() -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../src/integration_tests/fixtures/fake_pi_rpc.mjs")
        .canonicalize()
        .expect("find deterministic Pi fixture")
        .to_string_lossy()
        .into_owned()
}

fn set_thread_worktree(store: &exec_domain::store::Store, worktree: &Path) {
    std::fs::create_dir_all(worktree).expect("create managed worker worktree");
    store
        .lock_connection()
        .expect("open fixture store")
        .execute(
            "UPDATE threads SET worktree_path=?1 WHERE id='thread-1'",
            [worktree.to_string_lossy().as_ref()],
        )
        .expect("set fixture worktree");
}

#[test]
fn execctl_starts_a_managed_worker_from_its_planner_capability() {
    let (api_endpoint, api_server) = start_settings_server();
    let root = scratch_root();
    support::native_account::initialize(&root, "user-1");
    let mut daemon = exec_daemon::boot::boot(&root).expect("boot");
    daemon.services.cloud = DaemonCloudGateway::with_client(
        daemon.services.session.clone(),
        CloudApiClient::new(&api_endpoint).expect("validated loopback API endpoint"),
    );
    let socket_path = daemon.socket_path.clone();
    let token = daemon.token.value().to_owned();
    let services = daemon.services.clone();
    let _legacy_worker = seed_worker(
        services.store.as_ref(),
        InterfaceMode::Managed,
        "planner",
        "Planner",
        true,
        Some("parent-1"),
    );
    set_thread_worktree(services.store.as_ref(), &root.join("worktree"));
    let control = services
        .store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "parent-1",
            objective: "Coordinate the managed reviewer.",
            now_ms: 2,
        })
        .expect("allocate durable control root");
    let run_dir = services
        .store
        .prepare_file_channel_worker_directory("user-1", &control.run_id, &control.worker_id)
        .expect("prepare durable control root directory");
    // The production Harness Host runs unchanged. Its external vendor is the
    // deterministic Pi RPC fixture, so this transport test remains hermetic.
    // The reviewer route is pinned by the cloud stub to codex then pi, and the
    // missing codex binary below is what proves managed-route fallback.
    services
        .store
        .set_harness_executable_path("user-1", "codex", Some("/missing/codex"), 2)
        .expect("configure unavailable first candidate");
    let pi = fake_pi_executable();
    services
        .store
        .set_harness_executable_path("user-1", "pi", Some(&pi), 2)
        .expect("configure deterministic Pi candidate");
    // Delegation requires explicit Settings enablement: a configured binary
    // alone must never make an agent delegatable.
    services
        .store
        .set_harness_enabled("user-1", "pi", true, 2)
        .expect("enable Pi for delegation");
    let issuer = services.delegations.issuer(
        VerifiedPrincipal {
            user_id: "user-1".to_owned(),
            organization_id: Some("org_1".to_owned()),
            organization_role: None,
        },
        None,
    );
    let environment = issuer
        .issue(WorkerDelegationRequest {
            user_id: "user-1".to_owned(),
            worker_id: control.worker_id,
            generation: control.generation,
            run_id: control.run_id,
            run_dir,
            thread_id: "thread-1".to_owned(),
            parent_conversation_id: "parent-1".to_owned(),
            conversation_id: Some("parent-1".to_owned()),
            may_delegate: true,
        })
        .expect("issue planner capability");
    let shutdown = Shutdown::new();
    let server_shutdown = shutdown.clone();
    let server = thread::spawn(move || {
        exec_daemon::transport::local::serve(daemon, server_shutdown).expect("serve");
    });

    wait_for_socket(&socket_path);
    support::assert_wire_cannot_attest_account(&socket_path, &token);
    let shell = connect_with(
        &socket_path,
        &token,
        ConnectionOptions {
            principal: Some(WirePrincipal {
                user_id: "user-1".to_owned(),
                user: None,
                organization_id: Some("org_1".to_owned()),
                organization_role: None,
            }),
            session_epoch: 0,
            credential_responder: Some(Arc::new(TestCredentialResponder)),
            shell_effect_responder: None,
            tool_provider: None,
        },
    )
    .expect("shell connects");
    let output = Command::new(env!("CARGO_BIN_EXE_execctl"))
        .args([
            "delegate",
            "start",
            "--role",
            "builtin_reviewer",
            "--task",
            "Inspect the current change.",
        ])
        .env_clear()
        .env("EXEC_DAEMON_ENDPOINT", environment.daemon_endpoint)
        .env("EXEC_DELEGATION_CAP", environment.capability)
        .output()
        .expect("execctl runs");
    assert!(
        output.status.success(),
        "execctl failed: {:?}, stderr: {}",
        output.status,
        String::from_utf8_lossy(&output.stderr),
    );
    let started: serde_json::Value = serde_json::from_slice(&output.stdout).expect("start output");
    let child_id = started["workerId"]
        .as_str()
        .expect("started worker id")
        .to_owned();
    assert_ne!(child_id, "");
    assert_eq!(
        services
            .store
            .worker_scope("user-1", &child_id)
            .expect("worker scope")
            .expect("started worker")
            .attempt_state,
        "running"
    );
    shell
        .call(
            "orchestration_stop_worker",
            serde_json::json!({ "worker_id": child_id }),
            "cleanup-started-child",
            15_000,
        )
        .expect("shell stops spawned worker");
    api_server.join().expect("settings server completes");

    drop(shell);
    shutdown.request();
    server.join().expect("server drains and returns");
}
