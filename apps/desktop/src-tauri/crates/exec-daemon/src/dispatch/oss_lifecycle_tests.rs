//! Rapid enable/disable of the OSS memory gate: one child at most, a clean stop, and no outbox growth
//! while no provider key is configured.

use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::store::MemoryOutboxRecord;
use tempfile::tempdir;

use super::apply_oss_memory_enabled;
use crate::memory::{MemorySupervisor, OssMemoryGate};

fn managed_daemon(root: &std::path::Path) -> crate::boot::Daemon {
    let mut daemon = crate::boot::boot_test_fixture(root).unwrap();
    let fake_bin = root.join("fake_memoryd_stress");
    std::fs::write(&fake_bin, "#!/bin/sh\nsleep 5\n").unwrap();
    std::fs::set_permissions(&fake_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let managed =
        Arc::new(MemorySupervisor::with_config(root, fake_bin, Duration::from_millis(40)).unwrap());
    managed.set_managed_lifecycle(true);
    daemon.services.memory = managed;
    daemon.services.oss_memory_gate = OssMemoryGate::new(true, false);
    daemon
}

fn record(id: &str) -> MemoryOutboxRecord {
    MemoryOutboxRecord {
        id: id.into(),
        harness_id: "codex".into(),
        native_session_id: "native-1".into(),
        project_id: None,
        event_kind: "message".into(),
        payload_json: "{}".into(),
        enqueued_at: 1,
        status: "pending".into(),
    }
}

#[test]
fn rapid_true_false_true_ends_with_one_running_child_and_a_clean_stop() {
    let root = tempdir().unwrap();
    let daemon = managed_daemon(root.path());
    let services = &daemon.services;

    for _ in 0..5 {
        apply_oss_memory_enabled(services, true);
        apply_oss_memory_enabled(services, false);
    }
    apply_oss_memory_enabled(services, true);
    assert!(services.oss_memory_gate.is_enabled());
    assert!(
        services.memory.is_monitor_active(),
        "one monitor owns the lifecycle"
    );

    apply_oss_memory_enabled(services, false);
    assert!(!services.oss_memory_gate.is_enabled());
    assert!(
        !services.memory.is_child_running(),
        "the stop leaves no child"
    );
    assert!(!services.memory.is_monitor_active(), "and no monitor");

    // A stop after a stop is harmless.
    apply_oss_memory_enabled(services, false);
    assert!(!services.memory.is_child_running());
    assert_no_orphans(root.path());
}

/// No process started from this test's fake binary survives the final stop, so no rapid toggle leaked a
/// second child that nothing owns any more.
fn assert_no_orphans(root: &std::path::Path) {
    let needle = root.join("fake_memoryd_stress");
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    loop {
        let found = std::process::Command::new("pgrep")
            .arg("-f")
            .arg(&needle)
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false);
        if !found {
            return;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "a memory child outlived the final stop"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn outbox_stops_growing_while_the_gate_is_closed_and_resumes_when_it_opens() {
    let root = tempdir().unwrap();
    let daemon = managed_daemon(root.path());
    let services = &daemon.services;

    apply_oss_memory_enabled(services, false);
    for index in 0..50 {
        services
            .store
            .enqueue_memory_outbox(&record(&format!("closed-{index}")))
            .unwrap();
    }
    assert_eq!(services.store.fetch_memory_outbox(100).unwrap().len(), 0);

    apply_oss_memory_enabled(services, true);
    services
        .store
        .enqueue_memory_outbox(&record("open"))
        .unwrap();
    let pending = services.store.fetch_memory_outbox(100).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].id, "open");
    apply_oss_memory_enabled(services, false);
}
