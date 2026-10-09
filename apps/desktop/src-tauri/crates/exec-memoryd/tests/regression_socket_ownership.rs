//! Starting a listener must preserve another listener and unrelated files.
#[path = "support/memory_v2.rs"]
mod memory_v2;
use exec_memoryd::{
    db::DbHandle,
    health::HealthTracker,
    server::{run_ingest_server, run_query_server},
    shutdown::ShutdownCoordinator,
};
use std::{os::unix::fs::MetadataExt, sync::Arc, time::Duration};

#[tokio::test]
async fn query_listener_refuses_a_live_socket_without_replacing_it() {
    let root = tempfile::tempdir().unwrap();
    let config = memory_v2::daemon_config(root.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let socket = root.path().join("memory.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let inode = std::fs::symlink_metadata(&socket).unwrap().ino();
    let shutdown = ShutdownCoordinator::new();
    let result = tokio::time::timeout(
        Duration::from_secs(1),
        run_query_server(
            &socket,
            db,
            Arc::new(HealthTracker::new()),
            shutdown.subscribe(),
        ),
    )
    .await;
    assert!(matches!(result, Ok(Err(_))), "{result:?}");
    assert_eq!(std::fs::symlink_metadata(&socket).unwrap().ino(), inode);
    drop(listener);
}
#[tokio::test]
async fn ingest_listener_preserves_an_unrelated_file_at_its_path() {
    let root = tempfile::tempdir().unwrap();
    let config = memory_v2::daemon_config(root.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let socket = root.path().join("memory-ingest.sock");
    std::fs::write(&socket, b"preserve").unwrap();
    let shutdown = ShutdownCoordinator::new();
    let result = tokio::time::timeout(
        Duration::from_secs(1),
        run_ingest_server(&socket, db, None, shutdown.subscribe()),
    )
    .await;
    assert!(matches!(result, Ok(Err(_))), "{result:?}");
    assert_eq!(std::fs::read(&socket).unwrap(), b"preserve");
}
