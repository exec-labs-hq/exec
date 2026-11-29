//! Deterministic account and connection lifecycle fences exercised at router boundaries.

use std::sync::{mpsc, Arc};
use std::time::Duration;

use exec_daemon::client::{DaemonClient, DaemonEvent};
use serde_json::json;
use tempfile::TempDir;

use super::catalog::SshHostCatalog;
use super::endpoint::validate_endpoint_fields;
use super::router::SshHostRouter;
use super::tests_aggregate::{signed_in_auth, spawn_fake_daemon, spawn_fake_daemon_with};
use super::types::{SshAuthMethod, SshHostConnectInput, SshHostState, SshHostUpdateInput};

struct Fixture {
    _root: TempDir,
    router: Arc<SshHostRouter>,
    host_id: String,
}

impl Fixture {
    fn new(client: Arc<DaemonClient>) -> Self {
        let root = TempDir::new().unwrap();
        let home = root.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        let catalog = Arc::new(SshHostCatalog::open(&root.path().join("data"), &home).unwrap());
        let input = SshHostConnectInput {
            host_id: None,
            label: "Runner".into(),
            hostname: "runner.example.test".into(),
            username: "ubuntu".into(),
            port: 22,
            auth_method: SshAuthMethod::Agent,
            expected_fingerprint: "SHA256:fixture".into(),
            accept_fingerprint_change: false,
            identity_file: None,
            ssh_config_alias: None,
        };
        let endpoint = validate_endpoint_fields(
            &input.hostname,
            &input.username,
            input.port,
            input.auth_method,
            None,
        )
        .unwrap();
        let (_, stored) = catalog
            .upsert_for_connect("user_1", &input, &endpoint, 100)
            .unwrap();
        let (local, _socket) = spawn_fake_daemon("local");
        let router = SshHostRouter::new_for_test(signed_in_auth("user_1"), catalog, local);
        let (stamp, ()) = router
            .reserve_connection("user_1", router.auth.transition_epoch(), || {
                Ok((stored.id.clone(), ()))
            })
            .unwrap();
        router
            .install_connected_client(&stamp, client, || Ok(()))
            .unwrap();
        Self {
            _root: root,
            router,
            host_id: stored.id,
        }
    }
}

#[test]
fn ssh_rpc_reply_is_dropped_when_the_native_account_changes() {
    let (requested_tx, requested_rx) = mpsc::sync_channel(1);
    let (finish_tx, finish_rx) = mpsc::sync_channel(1);
    let (client, _socket) = spawn_fake_daemon_with("runner", move |name| {
        if name == "read_file" {
            requested_tx.send(()).unwrap();
            finish_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        }
    });
    let fixture = Fixture::new(client);
    let router = fixture.router.clone();
    let host_id = fixture.host_id.clone();
    let call = std::thread::spawn(move || {
        router.route_unary(
            Some(&host_id),
            "read_file",
            json!({ "path": "/home/ubuntu/ordinary.md" }),
        )
    });
    requested_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    fixture.router.auth.clear().unwrap();
    finish_tx.send(()).unwrap();

    let result = call.join().unwrap();
    assert!(
        result.is_err(),
        "the response belongs to the retired account"
    );
}

#[test]
fn ssh_queued_event_is_dropped_after_manual_disconnect() {
    let (client, _socket) = spawn_fake_daemon("runner");
    let fixture = Fixture::new(client);
    let (_, _, stamp) = fixture
        .router
        .live_slot_for(
            "user_1",
            &fixture.host_id,
            fixture.router.auth.transition_epoch(),
        )
        .unwrap();
    fixture
        .router
        .disconnect_host("user_1", &fixture.host_id)
        .unwrap();
    let event = DaemonEvent {
        name: "workspace-changed".into(),
        payload: json!({ "threadId": "fixture-thread" }),
        subscription_id: "ssh-fixture".into(),
        sequence: "1".into(),
        cursor: "1".into(),
        delivery: "durable_state".into(),
    };
    let mut delivered = false;
    fixture
        .router
        .deliver_remote_event(&stamp, event, |_, _| delivered = true);
    assert!(
        !delivered,
        "the queued event belongs to the retired connection"
    );
}

#[test]
fn ssh_current_pump_keeps_pty_output_on_the_original_tab_after_reconnect() {
    let (client, _socket) = spawn_fake_daemon("runner");
    let fixture = Fixture::new(client);
    let router = &fixture.router;
    let epoch = router.auth.transition_epoch();
    let (_, _, previous) = router
        .live_slot_for("user_1", &fixture.host_id, epoch)
        .unwrap();
    router
        .pty_routes
        .lock()
        .unwrap()
        .insert("terminal".into(), previous.clone());

    router.handle_unexpected_disconnect(&previous);
    let (_, _, current) = router
        .live_slot_for("user_1", &fixture.host_id, epoch)
        .unwrap();
    let (replacement, _socket) = spawn_fake_daemon("reconnected-runner");
    router
        .install_connected_client(&current, replacement, || Ok(()))
        .unwrap();

    let event = DaemonEvent {
        name: "pty-data-terminal".into(),
        payload: json!("ordinary output"),
        subscription_id: "ssh-fixture".into(),
        sequence: "1".into(),
        cursor: "1".into(),
        delivery: "ephemeral_stream".into(),
    };
    assert!(
        !router.deliver_remote_event(&previous, event.clone(), |_, _| {
            panic!("the retired connection emitted PTY output");
        })
    );
    let mut delivered = None;
    assert!(router.deliver_remote_event(&current, event, |name, _| delivered = Some(name)));
    assert_eq!(delivered.as_deref(), Some("pty-data-terminal"));
}

#[test]
fn pending_computer_revocation_blocks_admission_until_runner_acknowledges() {
    let (previous, _socket) = spawn_fake_daemon("previous");
    let fixture = Fixture::new(previous);
    let router = &fixture.router;
    let epoch = router.auth.transition_epoch();
    router.disconnect_host("user_1", &fixture.host_id).unwrap();
    router
        .update_host_settings(
            "user_1",
            epoch,
            &SshHostUpdateInput {
                host_id: fixture.host_id.clone(),
                expected_revision: None,
                label: None,
                computer_use_opt_in: Some(false),
            },
        )
        .unwrap();

    let (requested, requests) = mpsc::channel();
    let (candidate, _socket) = spawn_fake_daemon_with("candidate", move |op| {
        if op == "remote_tool_action" {
            requested.send(()).unwrap();
        }
    });
    let (stamp, ()) = router
        .reserve_connection("user_1", epoch, || Ok((fixture.host_id.clone(), ())))
        .unwrap();
    let result = router.install_connected_client(&stamp, candidate, || Ok(()));
    assert_eq!(result.unwrap_err().code, "computer_consent_unconfirmed");
    requests.recv_timeout(Duration::from_secs(1)).unwrap();
    let summary = &router.snapshot_for_user("user_1").unwrap().hosts[0];
    assert_ne!(summary.state, SshHostState::Connected);
    assert!(summary.pending_consent_revoke);

    let (candidate, _socket) = spawn_fake_daemon("consent-runner");
    router
        .install_connected_client(&stamp, candidate, || Ok(()))
        .unwrap();
    let summary = &router.snapshot_for_user("user_1").unwrap().hosts[0];
    assert_eq!(summary.state, SshHostState::Connected);
    assert!(!summary.pending_consent_revoke);
    assert!(summary.capabilities.computer_use_consent_confirmed);
    assert!(!summary.capabilities.computer_use_opt_in);
}
