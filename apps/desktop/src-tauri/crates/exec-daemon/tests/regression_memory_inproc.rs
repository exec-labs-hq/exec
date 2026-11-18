//! RFC-B4: with `EXEC_OPT_MEMORYD_INPROC=1` the supervisor hosts the memory service on a thread of
//! this process. The child binary path below does not exist, so any child spawn would fail the
//! test. This file holds one test on purpose: it sets process-wide environment variables, and an
//! integration test binary is its own process.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use exec_daemon::memory::MemorySupervisor;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_supervisor_serves_stops_and_restarts_the_service_without_a_child_process() {
    let root = PathBuf::from("/tmp").join(format!("ip-{}", &uuid::Uuid::new_v4().to_string()[..8]));
    std::fs::create_dir_all(root.join("home")).unwrap();
    // The service reads HOME for notes and for scanning agent sources. Keep both in the fixture.
    std::env::set_var("HOME", root.join("home"));
    std::env::set_var("EXEC_OPT_MEMORYD_INPROC", "1");

    let supervisor = Arc::new(
        MemorySupervisor::with_config(
            &root,
            PathBuf::from("/nonexistent/exec-memoryd"),
            Duration::from_secs(10),
        )
        .unwrap(),
    );
    supervisor
        .start()
        .await
        .expect("the in-process service reports healthy");
    assert!(supervisor.is_child_running());
    assert!(supervisor.manager().check_health().await);

    supervisor.stop();
    assert!(!supervisor.is_child_running());
    assert!(
        !supervisor.manager().check_health().await,
        "nothing answers after the stop"
    );

    supervisor
        .start()
        .await
        .expect("a restart in the same process works");
    assert!(supervisor.manager().check_health().await);

    // The switch is read at every start: `0` goes back to the child process, which cannot start
    // here, and that is reported rather than silently served in-process.
    supervisor.stop();
    std::env::set_var("EXEC_OPT_MEMORYD_INPROC", "0");
    let error = supervisor
        .start()
        .await
        .expect_err("the child binary does not exist");
    assert!(error.message.contains("exec-memoryd"), "{}", error.message);
    supervisor.stop();
    let _ = std::fs::remove_dir_all(&root);
}
