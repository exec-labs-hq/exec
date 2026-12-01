use exec_domain::VerifiedPrincipal;
use serde_json::json;
use tempfile::tempdir;

use super::*;
use crate::dispatch::{dispatch_unary, RequestContext};

fn context() -> RequestContext {
    RequestContext {
        principal: VerifiedPrincipal {
            user_id: "oss_local_user".into(),
        },
        subscriber_id: "oss-test".into(),
        control: None,
    }
}

#[test]
fn commercial_daemon_keeps_memory_enabled_even_if_oss_disable_is_applied() {
    let root = tempdir().unwrap();
    let mut daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    daemon.services.oss_memory_gate = OssMemoryGate::enabled_always();

    apply_oss_memory_enabled(&daemon.services, false);
    assert!(!daemon.services.oss_memory_gate.is_oss_mode());
    assert!(daemon.services.oss_memory_gate.is_enabled());
}

#[test]
fn oss_daemon_toggles_memory_gate_and_blocks_mutations_while_disabled() {
    let root = tempdir().unwrap();
    let mut daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    daemon.services.oss_memory_gate = OssMemoryGate::new(true, false);

    for blocked_op in [
        "memory_create",
        "memory_trajectory_process",
        "memory_sync_start",
        "memory_source_configure",
        "memory_source_refresh",
        "memory_candidate_approve",
        "memory_reindex_start",
    ] {
        let err = dispatch_unary(&daemon.services, &context(), blocked_op, json!({}))
            .expect_err(blocked_op);
        assert_eq!(err.code, "memory_not_configured");
        assert!(!err.retryable);
    }

    apply_oss_memory_enabled(&daemon.services, true);
    assert!(daemon.services.oss_memory_gate.is_enabled());

    apply_oss_memory_enabled(&daemon.services, false);
    assert!(!daemon.services.oss_memory_gate.is_enabled());
}

#[test]
fn oss_managed_lifecycle_starts_and_stops_memory_supervisor_and_monitor() {
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Arc;
    use std::time::Duration;

    let root = tempdir().unwrap();
    let mut daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    assert!(
        !daemon.services.memory.is_managed_lifecycle(),
        "unit test fixtures must keep managed_lifecycle=false by default"
    );

    let fake_bin = root.path().join("fake_memoryd_oss");
    std::fs::write(&fake_bin, "#!/bin/sh\nsleep 2\n").unwrap();
    std::fs::set_permissions(&fake_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let managed = Arc::new(
        crate::memory::MemorySupervisor::with_config(
            root.path(),
            fake_bin,
            Duration::from_millis(40),
        )
        .unwrap(),
    );
    managed.set_managed_lifecycle(true);
    daemon.services.memory = managed;
    daemon.services.oss_memory_gate = OssMemoryGate::new(true, false);
    assert!(!daemon.services.memory.is_monitor_active());

    apply_oss_memory_enabled(&daemon.services, true);
    assert!(daemon.services.oss_memory_gate.is_enabled());
    assert!(daemon.services.memory.is_monitor_active());

    apply_oss_memory_enabled(&daemon.services, false);
    assert!(!daemon.services.oss_memory_gate.is_enabled());
    assert!(!daemon.services.memory.is_monitor_active());
    assert!(!daemon.services.memory.is_child_running());
}

#[test]
fn daemon_client_update_oss_memory_round_trips_over_live_unix_socket() {
    use std::os::unix::net::UnixStream;
    use std::thread;
    use std::time::{Duration, Instant};

    use crate::client::{connect, DaemonClientError};
    use crate::supervise::Shutdown;
    use crate::wire::WirePrincipal;

    let root = tempdir().unwrap();
    let mut daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    daemon.services.oss_memory_gate = OssMemoryGate::new(true, false);
    let gate = daemon.services.oss_memory_gate.clone();
    let socket_path = daemon.socket_path.clone();
    let token = daemon.token.value().to_owned();

    let shutdown = Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let server = thread::spawn(move || {
        crate::transport::local::serve(daemon, serve_shutdown).expect("serve");
    });
    let deadline = Instant::now() + Duration::from_secs(3);
    while UnixStream::connect(&socket_path).is_err() {
        assert!(Instant::now() < deadline, "socket did not bind");
        thread::sleep(Duration::from_millis(10));
    }

    let client = connect(
        &socket_path,
        &token,
        WirePrincipal {
            user_id: "user_osslocal".into(),
            user: None,
        },
    )
    .expect("client connects");

    // While unconfigured, mutating memory RPCs are refused with memory_not_configured.
    let err = client
        .call("memory_sync_start", json!({}), "k-sync-1", 5_000)
        .expect_err("memory_sync_start refused while unconfigured");
    match err {
        DaemonClientError::Operation(op) => {
            let wire = serde_json::to_value(&op).unwrap();
            assert_eq!(
                wire["detail"]["service_error"]["code"],
                MEMORY_NOT_CONFIGURED_CODE
            );
            assert_eq!(
                wire["detail"]["service_error"]["message"],
                MEMORY_NOT_CONFIGURED_MESSAGE
            );
        }
        other => panic!("expected Operation error, got {other:?}"),
    }

    // Native control frame enables the gate on the live socket without breaking subsequent RPCs.
    client.update_oss_memory(true).expect("enable oss memory");
    let list = client
        .call(
            "orchestration_list_active",
            serde_json::Value::Null,
            "k-list-1",
            5_000,
        )
        .expect("connection stays healthy after update_oss_memory(true)");
    assert!(list.is_array());
    assert!(gate.is_enabled());

    // Disabling over the live socket immediately re-arms the mutation refusal.
    client.update_oss_memory(false).expect("disable oss memory");
    let err_after = client
        .call("memory_sync_start", json!({}), "k-sync-2", 5_000)
        .expect_err("memory_sync_start refused again after disable");
    match err_after {
        DaemonClientError::Operation(op) => {
            let wire = serde_json::to_value(&op).unwrap();
            assert_eq!(
                wire["detail"]["service_error"]["code"],
                MEMORY_NOT_CONFIGURED_CODE
            );
            assert_eq!(
                wire["detail"]["service_error"]["message"],
                MEMORY_NOT_CONFIGURED_MESSAGE
            );
        }
        other => panic!("expected Operation error, got {other:?}"),
    }
    assert!(!gate.is_enabled());

    drop(client);
    shutdown.request();
    server.join().expect("server drains cleanly");
}
