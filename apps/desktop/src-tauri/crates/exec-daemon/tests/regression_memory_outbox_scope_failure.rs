//! A temporary repository lookup failure must not forward legacy UUID scopes.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use exec_daemon::memory::{run_outbox_forwarder, MemoryManager};
use exec_domain::store::{MemoryOutboxRecord, Store};
use exec_memory_protocol::{MemoryProtocolError, RawIngestEvent};
use exec_memoryd::config::MemoryConfig;
use exec_memoryd::db::{run_migrations, DbHandle};
use exec_memoryd::server::run_ingest_server;
use exec_memoryd::shutdown::ShutdownSignal;

#[tokio::test]
async fn repository_lookup_failure_retains_legacy_outbox_records() {
    let temp = tempfile::Builder::new()
        .prefix("memory-outbox-scope-")
        .tempdir_in("/tmp")
        .unwrap();
    let mut config = MemoryConfig::new(temp.path().join("memory"));
    config.notes_root = temp.path().join("notes");
    config.home_dir = Some(temp.path().to_path_buf());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).map_err(|error| MemoryProtocolError::Internal(error.to_string()))
    })
    .await
    .unwrap();
    let manager = MemoryManager::new(&config.data_dir);
    let shutdown = ShutdownSignal::new();
    let ingest = {
        let path = manager.ingest_socket().to_path_buf();
        let db = db.clone();
        let signal = shutdown.subscribe();
        tokio::spawn(async move { run_ingest_server(&path, db, None, signal).await })
    };
    tokio::time::timeout(Duration::from_secs(5), async {
        while !manager.ingest_socket().exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();

    let store = Arc::new(Store::open_in_memory().unwrap());
    {
        let connection = store.lock_connection().unwrap();
        connection
            .execute_batch("ALTER TABLE repositories RENAME TO repositories_unavailable")
            .unwrap();
    }
    let event = RawIngestEvent {
        logical_key: "legacy-event".into(),
        sequence: 1,
        occurred_at: chrono::Utc::now().timestamp(),
        event_kind: "message".into(),
        role: Some("user".into()),
        tool_name: None,
        visible_content: Some("Check the build".into()),
        result_summary: None,
        outcome: None,
        metadata_json: None,
    };
    store
        .enqueue_memory_outbox(&MemoryOutboxRecord {
            id: "legacy-row".into(),
            harness_id: "codex".into(),
            native_session_id: "legacy-session".into(),
            project_id: Some("repository-uuid".into()),
            event_kind: "message".into(),
            payload_json: serde_json::to_string(&event).unwrap(),
            enqueued_at: chrono::Utc::now().timestamp(),
            status: "pending".into(),
        })
        .unwrap();

    let stop = Arc::new(AtomicBool::new(false));
    let forwarder = tokio::spawn(run_outbox_forwarder(store.clone(), manager, stop.clone()));
    tokio::time::sleep(Duration::from_secs(1)).await;
    let pending = store.fetch_memory_outbox(10).unwrap();
    let trajectories = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM trajectories", [], |row| {
                row.get::<_, i64>(0)
            })
            .map_err(|error| MemoryProtocolError::Internal(error.to_string()))
        })
        .await
        .unwrap();

    stop.store(true, Ordering::Relaxed);
    forwarder.abort();
    let _ = forwarder.await;
    shutdown.shutdown();
    ingest.await.unwrap().unwrap();
    assert_eq!(pending.len(), 1, "the legacy row must stay retryable");
    assert_eq!(trajectories, 0, "an unmapped UUID must not enter memoryd");
}
