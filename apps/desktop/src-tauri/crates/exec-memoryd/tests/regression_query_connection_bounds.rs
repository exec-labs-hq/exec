//! Idle or excessive query clients must not hold unbounded server tasks.

use std::sync::Arc;
use std::time::Duration;

use exec_memory_protocol::frames::{read_frame, write_frame};
use exec_memory_protocol::{MemoryOp, MemoryRequest, MEMORY_PROTOCOL_VERSION};
use exec_memoryd::config::MemoryConfig;
use exec_memoryd::db::DbHandle;
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::run_query_server;
use exec_memoryd::shutdown::ShutdownSignal;
use tempfile::tempdir;
use tokio::io::AsyncReadExt;
use tokio::net::UnixStream;

async fn start_server() -> (
    tempfile::TempDir,
    MemoryConfig,
    ShutdownSignal,
    tokio::task::JoinHandle<Result<(), exec_memory_protocol::MemoryProtocolError>>,
) {
    let temp = tempdir().unwrap();
    let config = memory_v2::daemon_config(temp.path());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn)
            .map_err(|error| exec_memory_protocol::MemoryProtocolError::Internal(error.to_string()))
    })
    .await
    .unwrap();
    let shutdown = ShutdownSignal::new();
    let socket_path = config.query_socket_path.clone();
    let signal = shutdown.subscribe();
    let task = tokio::spawn(async move {
        run_query_server(&socket_path, db, Arc::new(HealthTracker::new()), signal).await
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if config.query_socket_path.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    (temp, config, shutdown, task)
}

#[tokio::test]
async fn idle_query_connection_closes_within_a_fixed_bound() {
    let (_temp, config, shutdown, task) = start_server().await;
    let mut stream = UnixStream::connect(&config.query_socket_path)
        .await
        .unwrap();
    let mut byte = [0];
    let read = tokio::time::timeout(Duration::from_secs(6), stream.read(&mut byte)).await;
    shutdown.shutdown();
    task.await.unwrap().unwrap();

    assert_eq!(read.unwrap().unwrap(), 0, "idle socket must be closed");
}

#[tokio::test]
async fn excess_query_connection_is_rejected_without_waiting_for_idle_timeout() {
    let (_temp, config, shutdown, task) = start_server().await;
    let mut held = Vec::new();
    for _ in 0..32 {
        let mut stream = UnixStream::connect(&config.query_socket_path)
            .await
            .unwrap();
        let request = MemoryRequest {
            version: MEMORY_PROTOCOL_VERSION,
            request_id: "hold".into(),
            deadline_ms: 1_000,
            op: MemoryOp::Health,
        };
        write_frame(&mut stream, &serde_json::to_vec(&request).unwrap())
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), read_frame(&mut stream))
            .await
            .unwrap()
            .unwrap();
        held.push(stream);
    }
    let mut overflow = UnixStream::connect(&config.query_socket_path)
        .await
        .unwrap();
    let mut byte = [0];
    let read = tokio::time::timeout(Duration::from_secs(2), overflow.read(&mut byte)).await;
    shutdown.shutdown();
    task.await.unwrap().unwrap();

    assert_eq!(read.unwrap().unwrap(), 0, "excess socket must be closed");
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
