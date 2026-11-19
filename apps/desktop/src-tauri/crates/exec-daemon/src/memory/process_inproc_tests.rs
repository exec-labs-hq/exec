//! The in-process host keeps the bounds the child process used to provide.
use super::client::MemoryManager;
use super::process_inproc::InProcess;
use exec_memoryd::shutdown::ShutdownCoordinator;
use std::time::{Duration, Instant};

fn eventually(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !done() {
        assert!(Instant::now() < deadline, "{what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn a_service_that_waits_for_shutdown_stops_cleanly_and_quickly() {
    let shutdown = ShutdownCoordinator::new();
    let mut signal = shutdown.subscribe();
    let host = InProcess::host(shutdown, move || async move {
        signal.recv().await;
        Ok(())
    })
    .unwrap();
    assert!(host.is_running());
    let started = Instant::now();
    assert!(host.stop(Duration::from_secs(3)), "it ended in time");
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[test]
fn a_stalled_service_cannot_hold_a_stop_open() {
    let shutdown = ShutdownCoordinator::new();
    let host = InProcess::host(shutdown, || async {
        // Ignores shutdown and blocks its thread, like a wedged native call.
        std::thread::sleep(Duration::from_secs(3));
        Ok(())
    })
    .unwrap();
    let started = Instant::now();
    assert!(
        !host.stop(Duration::from_millis(200)),
        "reported as not ended"
    );
    assert!(
        started.elapsed() < Duration::from_millis(1500),
        "stop returned within its bound ({:?})",
        started.elapsed()
    );
}

#[test]
fn a_panicking_service_reads_as_ended_and_does_not_take_the_process_down() {
    let host = InProcess::host(ShutdownCoordinator::new(), || async {
        panic!("injected fault");
        #[allow(unreachable_code)]
        Ok(())
    })
    .unwrap();
    eventually("the panic is reported as an ended service", || {
        !host.is_running()
    });
    assert!(
        host.stop(Duration::from_secs(1)),
        "stopping an ended host is immediate"
    );
}

#[test]
fn a_failing_service_reads_as_ended_so_the_supervisor_can_restart_it() {
    let host = InProcess::host(ShutdownCoordinator::new(), || async {
        Err("could not take the memory ownership lock".to_string())
    })
    .unwrap();
    eventually("the failure is reported as an ended service", || {
        !host.is_running()
    });
}

fn config(root: &std::path::Path, token: &str) -> exec_memoryd::MemoryConfig {
    let mut config = exec_memoryd::MemoryConfig::new(root.join("memory"));
    config.notes_root = root.join("notes");
    config.home_dir = Some(root.join("home"));
    config.owner_token = Some(token.to_string());
    config
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_real_service_serves_stops_and_serves_again_in_this_process() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("memory")).unwrap();
    let manager = MemoryManager::new(&root.path().join("memory"));
    for round in 0..2 {
        let token = format!("owner-{round}");
        let host = InProcess::start(config(root.path(), &token)).unwrap();
        let mut healthy = false;
        for _ in 0..200 {
            if manager
                .check_health_for_owner(Duration::from_millis(200), token.clone())
                .await
            {
                healthy = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(
            healthy,
            "round {round}: the service answers for its own owner token"
        );
        assert!(
            !manager
                .check_health_for_owner(Duration::from_millis(200), "someone-else".into())
                .await,
            "an answer for another owner is not accepted"
        );
        let stopped = tokio::task::spawn_blocking(move || host.stop(Duration::from_secs(5)))
            .await
            .unwrap();
        assert!(
            stopped,
            "round {round}: a healthy service stops within its bound"
        );
        assert!(
            !manager
                .check_health_for_owner(Duration::from_millis(200), token)
                .await,
            "round {round}: nothing answers after the stop"
        );
    }
}

#[test]
fn host_stop_outlasts_graceful_quiesce_and_releases_service_before_runtime_teardown() {
    use super::process_host::Host;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    let root = tempfile::tempdir().unwrap();
    let data_dir = root.path().join("memory");
    let notes_root = root.path().join("notes");
    std::fs::create_dir_all(&data_dir).unwrap();
    std::fs::create_dir_all(&notes_root).unwrap();

    let ownership = exec_memoryd::ownership::MemoryOwnership::acquire(&data_dir, &notes_root)
        .expect("initial ownership lock");
    let dropped_before_blocking_pool = Arc::new(AtomicBool::new(false));
    let dropped_flag = dropped_before_blocking_pool.clone();

    struct DropProbe(Arc<AtomicBool>);
    impl Drop for DropProbe {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    let probe = DropProbe(dropped_flag);
    let observed_during_runtime_drain = Arc::new(AtomicBool::new(false));
    let observed_flag = observed_during_runtime_drain.clone();

    let shutdown = ShutdownCoordinator::new();
    let mut sig = shutdown.subscribe();
    let inproc = InProcess::host(shutdown, move || async move {
        let _ownership = ownership;
        let _probe = probe;
        sig.recv().await;
        // Simulate `quiesce_gracefully(600ms, 1500ms)` + task drain (> 2s old STOP_GRACE).
        tokio::time::sleep(Duration::from_millis(2200)).await;
        let check_dropped = dropped_before_blocking_pool.clone();
        tokio::task::spawn_blocking(move || {
            std::thread::sleep(Duration::from_millis(150));
            observed_flag.store(check_dropped.load(Ordering::SeqCst), Ordering::SeqCst);
        });
        Ok(())
    })
    .unwrap();

    Host::InProcess(inproc).stop();

    assert!(
        observed_during_runtime_drain.load(Ordering::SeqCst),
        "service resources must drop before runtime.shutdown_timeout drains blocking pool"
    );
    exec_memoryd::ownership::MemoryOwnership::acquire(&data_dir, &notes_root)
        .expect("immediate restart must acquire .owner.lock without contention");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn host_stop_with_idle_socket_client_releases_locks_for_immediate_restart() {
    use super::process_host::Host;

    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("memory")).unwrap();
    let manager = MemoryManager::new(&root.path().join("memory"));

    let cfg1 = config(root.path(), "owner-1");
    let query_sock = cfg1.query_socket_path.clone();
    let host = InProcess::start(cfg1).unwrap();
    let mut healthy = false;
    for _ in 0..200 {
        if manager
            .check_health_for_owner(Duration::from_millis(200), "owner-1".into())
            .await
        {
            healthy = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(healthy, "initial in-process service must become healthy");

    // Hold an idle client stream open across `Host::stop()`, matching a live UI/daemon client.
    let _idle_client = tokio::net::UnixStream::connect(&query_sock)
        .await
        .expect("connect idle client to query socket");
    tokio::time::sleep(Duration::from_millis(30)).await;

    tokio::task::spawn_blocking(move || Host::InProcess(host).stop())
        .await
        .unwrap();

    // Immediately after `Host::stop()` returns, `.owner.lock` must already be free.
    drop(
        exec_memoryd::ownership::MemoryOwnership::acquire(
            &root.path().join("memory"),
            &root.path().join("notes"),
        )
        .expect("ownership lock must be free immediately when Host::stop() returns"),
    );

    let restarted = InProcess::start(config(root.path(), "owner-2")).unwrap();
    let mut restarted_healthy = false;
    for _ in 0..200 {
        if manager
            .check_health_for_owner(Duration::from_millis(200), "owner-2".into())
            .await
        {
            restarted_healthy = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let stopped = tokio::task::spawn_blocking(move || restarted.stop(Duration::from_secs(6)))
        .await
        .unwrap();
    assert!(
        restarted_healthy,
        "immediate restart after stopping with an idle client must become healthy"
    );
    assert!(stopped);
}
