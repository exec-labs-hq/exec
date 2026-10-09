//! A completion hint must not be lost when its first event shares an outbox pass.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use exec_daemon::memory::{run_outbox_forwarder, MemoryManager};
use exec_domain::store::{MemoryOutboxRecord, Store, MEMORY_OUTBOX_COMPLETION_HINT};
use exec_memory_protocol::{MemoryProtocolError, RawIngestEvent};
use exec_memoryd::config::MemoryConfig;
use exec_memoryd::db::{run_migrations, DbHandle};
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::{run_ingest_server, run_query_server};
use exec_memoryd::shutdown::ShutdownSignal;

#[tokio::test]
async fn new_trajectory_is_ingested_before_its_completion_hint_is_acknowledged() {
    let temp = tempfile::Builder::new()
        .prefix("memory-outbox-")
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
    let query = {
        let path = manager.query_socket().to_path_buf();
        let db = db.clone();
        let signal = shutdown.subscribe();
        tokio::spawn(async move {
            run_query_server(&path, db, Arc::new(HealthTracker::new()), signal).await
        })
    };
    let ingest = {
        let path = manager.ingest_socket().to_path_buf();
        let db = db.clone();
        let signal = shutdown.subscribe();
        tokio::spawn(async move { run_ingest_server(&path, db, None, signal).await })
    };
    tokio::time::timeout(Duration::from_secs(5), async {
        while !manager.query_socket().exists() || !manager.ingest_socket().exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();

    let now = chrono::Utc::now().timestamp();
    let store = Arc::new(Store::open_in_memory().unwrap());
    let repository_path = temp.path().join("repository");
    std::fs::create_dir(&repository_path).unwrap();
    std::fs::create_dir(repository_path.join(".git")).unwrap();
    let canonical =
        exec_memoryd::scope::resolve_memory_scope(repository_path.to_str().unwrap()).unwrap();
    {
        let connection = store.lock_connection().unwrap();
        connection.execute(
            "INSERT INTO users (id, email, updated_at, last_seen_at) VALUES ('user', 'test@example.com', 1, 1)",
            [],
        ).unwrap();
        connection.execute(
            "INSERT INTO repositories (id, user_id, name, origin, created_at, updated_at, path, base_branch)
             VALUES ('repository-uuid', 'user', 'Repository', 'local', 1, 1, ?1, 'main')",
            [repository_path.to_str().unwrap()],
        ).unwrap();
    }
    let event = RawIngestEvent {
        logical_key: "first-event".into(),
        sequence: 1,
        occurred_at: now - 30,
        event_kind: "message".into(),
        role: Some("user".into()),
        tool_name: None,
        visible_content: Some("Please fix the build".into()),
        result_summary: None,
        outcome: None,
        metadata_json: None,
    };
    for (id, kind, payload) in [
        ("event", "message", serde_json::to_string(&event).unwrap()),
        ("hint", MEMORY_OUTBOX_COMPLETION_HINT, "{}".into()),
    ] {
        store
            .enqueue_memory_outbox(&MemoryOutboxRecord {
                id: id.into(),
                harness_id: "codex".into(),
                native_session_id: "new-session".into(),
                project_id: Some("repository-uuid".into()),
                event_kind: kind.into(),
                payload_json: payload,
                enqueued_at: now,
                status: "pending".into(),
            })
            .unwrap();
    }

    let stop = Arc::new(AtomicBool::new(false));
    let forwarder = tokio::spawn(run_outbox_forwarder(store.clone(), manager, stop.clone()));
    tokio::time::timeout(Duration::from_secs(5), async {
        while !store.fetch_memory_outbox(10).unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let query_project = canonical.clone();
    let (hinted, project_id, registered_root) = db
        .with_read(move |conn| {
            let trajectory = conn.query_row(
                "SELECT completed_hint_at, project_id FROM trajectories WHERE native_session_id = 'new-session'",
                [],
                |row| Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, Option<String>>(1)?)),
            ).map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
            let registered_root = conn.query_row(
                "SELECT root_path FROM memory_project_roots WHERE project_id = ?1",
                [&query_project],
                |row| row.get::<_, String>(0),
            ).map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
            Ok((trajectory.0, trajectory.1, registered_root))
        })
        .await
        .unwrap();
    stop.store(true, Ordering::Relaxed);
    forwarder.abort();
    let _ = forwarder.await;
    shutdown.shutdown();
    query.await.unwrap().unwrap();
    ingest.await.unwrap().unwrap();
    assert_eq!(hinted, Some(now));
    assert_eq!(project_id.as_deref(), Some(canonical.as_str()));
    assert_eq!(
        std::path::Path::new(&registered_root),
        repository_path.canonicalize().unwrap()
    );
}
