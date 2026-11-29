//! Wire fixtures for the bounded foreground aggregate read.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

use serde_json::json;
use tempfile::TempDir;

use super::catalog::SshHostCatalog;
use super::router::SshHostRouter;
use super::tests_aggregate::{
    attach_fake_host, signed_in_auth, spawn_fake_daemon, spawn_fake_daemon_with,
};

#[test]
fn ssh_aggregate_reads_fast_hosts_and_falls_back_while_another_host_is_still_busy() {
    let root = TempDir::new().unwrap();
    let home = root.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let catalog = Arc::new(SshHostCatalog::open(&root.path().join("data"), &home).unwrap());
    let (local, _socket) = spawn_fake_daemon("local");
    let router = SshHostRouter::new_for_test(signed_in_auth("user_1"), catalog, local);

    let (busy_started, busy_running) = mpsc::sync_channel(1);
    let (release_busy, until_released) = mpsc::sync_channel(1);
    let (fast_started, fast_running) = mpsc::sync_channel(1);
    let primed = AtomicBool::new(false);
    let (busy, _socket) = spawn_fake_daemon_with("cached", move |op| {
        if op == "load_workspace" && primed.swap(true, Ordering::Relaxed) {
            busy_started.send(()).unwrap();
            until_released.recv_timeout(Duration::from_secs(4)).unwrap();
        }
    });
    let (fast, _socket) = spawn_fake_daemon_with("fresh", move |op| {
        if op == "load_workspace" {
            fast_started.send(()).unwrap();
        }
    });
    let cached = attach_fake_host(&router, 2222, busy);
    attach_fake_host(&router, 2223, fast);
    router
        .route_unary(Some(&cached.id), "load_workspace", json!({}))
        .unwrap();

    let (finish, result) = mpsc::sync_channel(1);
    let aggregate = std::thread::spawn(move || {
        finish
            .send(router.route_unary(None, "load_workspace", json!({})))
            .unwrap();
    });
    busy_running.recv_timeout(Duration::from_secs(1)).unwrap();
    let fast_was_started = fast_running
        .recv_timeout(Duration::from_millis(500))
        .is_ok();
    let result_while_busy = result.recv_timeout(Duration::from_secs(2));
    let _ = release_busy.send(());
    aggregate.join().unwrap();

    assert!(
        fast_was_started,
        "the fast host must start while the first host is still busy"
    );
    let workspace = result_while_busy
        .expect("the aggregate must have an overall budget")
        .unwrap();
    let names: Vec<_> = workspace["repositories"]
        .as_array()
        .unwrap()
        .iter()
        .map(|repo| repo["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["app-local", "app-cached", "app-fresh"]);
}
