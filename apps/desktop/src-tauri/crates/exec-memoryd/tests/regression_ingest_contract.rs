use std::sync::Arc;
use std::time::Duration;

use exec_memory_protocol::frames::{read_frame, write_frame};
use exec_memory_protocol::limits::MAX_BATCH_EVENTS;
use exec_memory_protocol::{
    MemoryOp, MemoryProtocolError, MemoryRequest, MemoryResponse, RawIngestEvent,
    MEMORY_PROTOCOL_VERSION,
};
use exec_memoryd::config::MemoryConfig;
use exec_memoryd::db::DbHandle;
use exec_memoryd::server::{ingest::handle_ingest_req, run_ingest_server};
use exec_memoryd::shutdown::ShutdownSignal;
use tempfile::Builder;
use tokio::net::UnixStream;

fn event(index: usize) -> RawIngestEvent {
    RawIngestEvent {
        logical_key: format!("event-{index}"),
        sequence: index as u32,
        occurred_at: 1_700_000_000,
        event_kind: "message".into(),
        role: Some("user".into()),
        tool_name: None,
        visible_content: Some("A small observation".into()),
        result_summary: None,
        outcome: None,
        metadata_json: None,
    }
}

fn batch(count: usize) -> MemoryOp {
    MemoryOp::SubmitBatch {
        harness_id: "codex".into(),
        native_session_id: "ingest-contract".into(),
        project_id: None,
        events: (0..count).map(event).collect(),
    }
}

async fn migrated_db(config: &MemoryConfig) -> Arc<DbHandle> {
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).map_err(|error| MemoryProtocolError::Internal(error.to_string()))
    })
    .await
    .unwrap();
    db
}

#[tokio::test]
async fn ingest_socket_rejects_an_incompatible_protocol_version() {
    let temp = Builder::new()
        .prefix("memory-ingest-")
        .tempdir_in("/tmp")
        .unwrap();
    let config = memory_v2::daemon_config(temp.path());
    let db = migrated_db(&config).await;
    let shutdown = ShutdownSignal::new();
    let socket_path = config.ingest_socket_path.clone();
    let signal = shutdown.subscribe();
    let task = tokio::spawn(async move { run_ingest_server(&socket_path, db, None, signal).await });
    let mut stream = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(stream) = UnixStream::connect(&config.ingest_socket_path).await {
                break stream;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let request = MemoryRequest {
        version: MEMORY_PROTOCOL_VERSION - 1,
        request_id: "old-version".into(),
        deadline_ms: 3_000,
        op: batch(1),
    };
    write_frame(&mut stream, &serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let response: MemoryResponse =
        serde_json::from_slice(&read_frame(&mut stream).await.unwrap()).unwrap();
    shutdown.shutdown();
    task.await.unwrap().unwrap();

    assert!(matches!(
        response.result,
        Err(MemoryProtocolError::IncompatibleVersion(_))
    ));
}

#[tokio::test]
async fn ingest_rejects_oversized_batch_before_any_event_is_written() {
    let temp = Builder::new()
        .prefix("memory-ingest-")
        .tempdir_in("/tmp")
        .unwrap();
    let config = memory_v2::daemon_config(temp.path());
    let db = migrated_db(&config).await;

    let result = handle_ingest_req(&db, None, batch(MAX_BATCH_EVENTS + 1)).await;

    assert!(matches!(
        result,
        Err(MemoryProtocolError::InvalidRequest(_))
    ));
    let count: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM trajectory_events", [], |row| {
                row.get(0)
            })
            .map_err(|error| MemoryProtocolError::Internal(error.to_string()))
        })
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
