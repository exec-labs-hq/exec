//! Idle or excessive local hook clients must not hold unbounded server tasks.

use std::sync::Arc;
use std::time::Duration;

use exec_memoryd::config::MemoryConfig;
use exec_memoryd::db::DbHandle;
use exec_memoryd::server::run_ingest_server;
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
    let socket_path = config.ingest_socket_path.clone();
    let signal = shutdown.subscribe();
    let task = tokio::spawn(async move { run_ingest_server(&socket_path, db, None, signal).await });
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if config.ingest_socket_path.exists() {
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
async fn idle_ingest_connection_closes_within_a_fixed_bound() {
    let (_temp, config, shutdown, task) = start_server().await;
    let mut stream = UnixStream::connect(&config.ingest_socket_path)
        .await
        .unwrap();
    let mut byte = [0];
    let read = tokio::time::timeout(Duration::from_secs(6), stream.read(&mut byte)).await;
    shutdown.shutdown();
    task.await.unwrap().unwrap();

    assert_eq!(read.unwrap().unwrap(), 0, "idle socket must be closed");
}

#[tokio::test]
async fn excess_ingest_connection_is_rejected_without_waiting_for_idle_timeout() {
    let (_temp, config, shutdown, task) = start_server().await;
    let mut held = Vec::new();
    for _ in 0..32 {
        held.push(
            UnixStream::connect(&config.ingest_socket_path)
                .await
                .unwrap(),
        );
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    let mut overflow = UnixStream::connect(&config.ingest_socket_path)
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
