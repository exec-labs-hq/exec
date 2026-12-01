//! Regression tests for REV-031: MemoryService::start liveness and cleanup on timeout.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use uuid::Uuid;

use exec_daemon::memory::MemorySupervisor;
use exec_memoryd::shutdown::ShutdownSignal;

/// How long a launched child has to report healthy. Health returns the moment the child is ready, so
/// a long deadline costs nothing; it only has to outlast the first launch of a freshly written
/// script on a busy machine, which at 3 seconds failed the suite whenever the gates ran in parallel.
const HEALTH_DEADLINE: Duration = Duration::from_secs(10);

#[path = "support/memory_supervisor_fixture.rs"]
mod memory_supervisor_fixture;

struct TempDir(PathBuf);
impl TempDir {
    fn new() -> Self {
        let p = std::path::PathBuf::from("/tmp")
            .join(format!("es-{}", &Uuid::new_v4().to_string()[..8]));
        fs::create_dir_all(&p).expect("create temp dir");
        Self(p)
    }
    fn path(&self) -> &std::path::Path {
        &self.0
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[tokio::test]
async fn test_supervisor_does_not_latch_failure_on_timeout() {
    let tmp = TempDir::new();

    // Create a dummy executable that sleeps for 5 seconds without creating the socket
    let fake_bin = tmp.path().join("fake_memoryd");
    fs::write(&fake_bin, "#!/bin/sh\nsleep 5\n").expect("write fake script");
    fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).expect("chmod +x");

    let timeout = Duration::from_millis(150);

    let supervisor = Arc::new(
        MemorySupervisor::with_config(tmp.path(), fake_bin, timeout)
            .expect("supervisor initialized"),
    );

    // First start attempt should fail after timeout (readiness check fails)
    let res1 = supervisor.start().await;
    assert!(res1.is_err(), "Expected timeout failure on first start");
    let err1 = res1.err().unwrap();
    assert!(
        err1.message.contains("failed to report healthy"),
        "Error should be readiness timeout: {}",
        err1.message
    );

    // Process should be reaped and cleared, NOT left running or stored
    assert!(
        !supervisor.is_child_running(),
        "Child process must not be running after timeout failure"
    );

    // Second start attempt MUST NOT return Ok(()).
    // Bug REV-031 caused this to erroneously return Ok(()) because child was latched!
    let res2 = supervisor.start().await;
    assert!(
        res2.is_err(),
        "Second start after timeout failure must NOT return Ok(()) via latched child"
    );

    assert!(
        !supervisor.is_child_running(),
        "Child process must still be cleared after second failed attempt"
    );
}

#[tokio::test]
async fn test_supervisor_reaps_premature_exit() {
    let tmp = TempDir::new();

    // Create a dummy executable that exits immediately with failure
    let exit_bin = tmp.path().join("exit_early");
    fs::write(&exit_bin, "#!/bin/sh\nexit 42\n").expect("write exit script");
    fs::set_permissions(&exit_bin, fs::Permissions::from_mode(0o755)).expect("chmod +x");

    // The supervisor returns as soon as it sees the exit, so a long deadline costs nothing here.
    // It only has to outlast a slow first launch of a freshly written script on a busy machine,
    // which otherwise reports a health timeout instead of the premature exit under test.
    let timeout = Duration::from_secs(10);

    let supervisor = Arc::new(
        MemorySupervisor::with_config(tmp.path(), exit_bin, timeout)
            .expect("supervisor initialized"),
    );

    let res = supervisor.start().await;
    assert!(res.is_err(), "Expected failure due to premature exit");
    let err = res.err().unwrap();
    assert!(
        err.message.contains("exited prematurely"),
        "Error message should mention premature exit: {}",
        err.message
    );

    assert!(
        !supervisor.is_child_running(),
        "Child process must be reaped and cleared"
    );
}

#[tokio::test]
async fn supervisor_restarts_a_child_that_exits_after_becoming_healthy() {
    let tmp = TempDir::new();
    let fake_bin = tmp.path().join("exiting_child");
    fs::write(
        &fake_bin,
        "#!/bin/sh\nprintf '%s' \"$4\" > \"$2/child-owner\"\ncount=0\n[ -f \"$2/launches\" ] && count=$(cat \"$2/launches\")\nprintf '%s' $((count + 1)) > \"$2/launches\"\nsleep 0.2\n",
    )
    .expect("write fake child");
    fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).expect("chmod +x");

    let supervisor = Arc::new(
        MemorySupervisor::with_config(tmp.path(), fake_bin, HEALTH_DEADLINE)
            .expect("supervisor initialized"),
    );
    let shutdown = start_healthy_memory_fixture(&supervisor).await;
    supervisor
        .start()
        .await
        .expect("first child becomes healthy");

    let launches = tmp.path().join("memory").join("launches");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let count = fs::read_to_string(&launches)
            .ok()
            .and_then(|text| text.trim().parse::<u32>().ok())
            .unwrap_or(0);
        if count >= 2 {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "post-boot child exit must trigger a bounded restart"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    shutdown.shutdown();
}

#[tokio::test]
async fn explicit_stop_does_not_restart_the_memory_child() {
    let tmp = TempDir::new();
    let fake_bin = tmp.path().join("long_running_child");
    fs::write(
        &fake_bin,
        "#!/bin/sh\nprintf '%s' \"$4\" > \"$2/child-owner\"\ncount=0\n[ -f \"$2/launches\" ] && count=$(cat \"$2/launches\")\nprintf '%s' $((count + 1)) > \"$2/launches\"\nsleep 5\n",
    )
    .expect("write fake child");
    fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).expect("chmod +x");

    let supervisor = Arc::new(
        MemorySupervisor::with_config(tmp.path(), fake_bin, HEALTH_DEADLINE)
            .expect("supervisor initialized"),
    );
    let shutdown = start_healthy_memory_fixture(&supervisor).await;
    supervisor.start().await.expect("child becomes healthy");

    // Polling returns as soon as the launch is seen; the bound only matters on
    // a machine busy enough to delay a shell start by seconds.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while launch_count(tmp.path()) != 1 {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the initial child launch must be observed before stopping it"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    assert!(supervisor.is_monitor_active());
    supervisor.stop();
    tokio::time::sleep(Duration::from_millis(350)).await;

    assert_eq!(
        launch_count(tmp.path()),
        1,
        "an explicit shutdown must not be treated as a crash to restart"
    );
    assert!(!supervisor.is_child_running());
    assert!(
        !supervisor.is_monitor_active(),
        "explicit stop must exit the 100ms recovery monitor loop"
    );
    shutdown.shutdown();
}

fn launch_count(root: &std::path::Path) -> u32 {
    fs::read_to_string(root.join("memory").join("launches"))
        .ok()
        .and_then(|text| text.trim().parse().ok())
        .unwrap_or(0)
}

#[tokio::test]
async fn explicit_restart_restores_post_boot_crash_recovery() {
    let tmp = TempDir::new();
    let fake_bin = tmp.path().join("restartable_child");
    fs::write(&fake_bin, "#!/bin/sh\nprintf '%s' \"$4\" > \"$2/child-owner\"\ncount=0\n[ -f \"$2/launches\" ] && count=$(cat \"$2/launches\")\ncount=$((count + 1))\nprintf '%s' $count > \"$2/launches\"\n[ $count -eq 1 ] && sleep 5 || sleep 0.2\n")
        .unwrap();
    fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).unwrap();
    let supervisor =
        Arc::new(MemorySupervisor::with_config(tmp.path(), fake_bin, HEALTH_DEADLINE).unwrap());
    let shutdown = start_healthy_memory_fixture(&supervisor).await;
    supervisor.start().await.unwrap();
    wait_for_launches(tmp.path(), 1).await;
    supervisor.stop();
    assert!(!supervisor.is_monitor_active());
    tokio::time::sleep(Duration::from_millis(250)).await;
    supervisor.start().await.unwrap();
    assert!(supervisor.is_monitor_active());
    wait_for_launches(tmp.path(), 3).await;
    shutdown.shutdown();
}

async fn wait_for_launches(root: &std::path::Path, expected: u32) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while launch_count(root) < expected {
        assert!(
            tokio::time::Instant::now() < deadline,
            "expected {expected} child launches"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

async fn start_healthy_memory_fixture(supervisor: &MemorySupervisor) -> ShutdownSignal {
    memory_supervisor_fixture::start(supervisor, true).await
}

#[tokio::test]
async fn an_unrelated_ready_socket_cannot_approve_a_sleeping_child() {
    let tmp = TempDir::new();
    let fake_bin = tmp.path().join("unrelated_child");
    fs::write(&fake_bin, "#!/bin/sh\nsleep 5\n").unwrap();
    fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).unwrap();
    let supervisor = Arc::new(
        MemorySupervisor::with_config(tmp.path(), fake_bin, Duration::from_millis(200)).unwrap(),
    );
    let shutdown = memory_supervisor_fixture::start(&supervisor, false).await;
    assert!(
        supervisor.manager().check_health().await,
        "the unrelated owner reports normal Ready"
    );
    assert!(
        supervisor.start().await.is_err(),
        "normal health cannot authenticate the spawned child"
    );
    assert!(!supervisor.is_child_running());
    supervisor.stop();
    shutdown.shutdown();
}
