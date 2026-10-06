//! Regression coverage for delegation before an account has an organization.

use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::VerifiedPrincipal;

use crate::client::connect_delegated;
use crate::supervise::Shutdown;

static NEXT_SCRATCH_ID: AtomicU64 = AtomicU64::new(0);

fn scratch_root() -> PathBuf {
    let unique = NEXT_SCRATCH_ID.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!(
        "execd-offline-delegation-{}-{unique}",
        std::process::id()
    ));
    std::fs::create_dir_all(&root).expect("create test data root");
    root
}

fn wait_for_socket(path: &Path) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if UnixStream::connect(path).is_ok() {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("daemon socket never became connectable");
}

#[test]
fn organizationless_parent_lists_builtin_roles() {
    let root = scratch_root();
    let daemon = crate::boot::boot(&root).expect("boot daemon");
    // Offline means no cloud organization, while the native account remains signed in.
    daemon.services.accounts.attest_fixture(Some("user-1"));
    let socket_path = daemon.socket_path.clone();
    let delegation = daemon
        .services
        .delegations
        .issue_root(
            VerifiedPrincipal {
                user_id: "user-1".to_owned(),
                organization_id: None,
                organization_role: None,
            },
            "thread-1".to_owned(),
            "parent-1".to_owned(),
        )
        .expect("issue root delegation");
    let shutdown = Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let server = thread::spawn(move || {
        crate::transport::local::serve(daemon, serve_shutdown).expect("serve daemon");
    });

    wait_for_socket(&socket_path);
    let client = connect_delegated(&socket_path, &delegation.capability).expect("connect client");
    let catalog = client
        .call(
            "orchestration_delegation_catalog",
            serde_json::json!({}),
            "orgless-catalog",
            5_000,
        )
        .expect("built-in delegation catalog is available offline");

    assert!(catalog["canonical_role_ids"]
        .as_array()
        .expect("catalog roles")
        .iter()
        .any(|role_id| role_id == "builtin_planner"));

    drop(client);
    shutdown.request();
    server.join().expect("daemon drains");
}
