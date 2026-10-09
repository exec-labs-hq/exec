use std::fs;
use std::os::unix::fs::symlink;
use std::os::unix::fs::PermissionsExt;
use std::sync::{Arc, Barrier};
use std::time::Duration;

use exec_memory_protocol::{
    MemoryClient, MemoryOp, MemoryProtocolError, MemoryResult, ServiceHealth,
};
use exec_memoryd::config::MemoryConfig;
use exec_memoryd::db::DbHandle;
use exec_memoryd::ingest::envelope::IngestEventEnvelope;
use exec_memoryd::ingest::spool::SpoolManager;
use exec_memoryd::MemoryService;
use tempfile::tempdir;

fn event(harness_id: &str, logical_key: &str) -> IngestEventEnvelope {
    IngestEventEnvelope {
        harness_id: harness_id.into(),
        native_session_id: "spool-session".into(),
        logical_key: logical_key.into(),
        event_kind: "message".into(),
        sequence: 1,
        occurred_at: 1_700_000_000,
        role: Some("user".into()),
        tool_name: None,
        content: Some("A reusable observation".into()),
        result_summary: None,
        metadata: None,
        workspace_root: None,
        project_id: None,
        outcome: None,
    }
}

async fn run_startup(config: &MemoryConfig) {
    let service = MemoryService::new(config.clone());
    let shutdown = service.shutdown_coordinator().clone();
    let running = tokio::spawn(service.run());
    let client = MemoryClient::new(config.query_socket_path.clone());
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if matches!(
                client
                    .execute_with_timeout(MemoryOp::Health, Duration::from_millis(100))
                    .await,
                Ok(MemoryResult::Health(ServiceHealth::Ready))
            ) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    shutdown.shutdown();
    running.await.unwrap().unwrap();
}

#[tokio::test]
async fn live_service_replays_offline_hook_spool_without_restart() {
    let temp = tempdir().unwrap();
    let config = memory_v2::daemon_config(temp.path());
    let service = MemoryService::new(config.clone());
    let shutdown = service.shutdown_coordinator().clone();
    let service_task = tokio::spawn(service.run());
    let client = MemoryClient::new(config.query_socket_path.clone());
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if matches!(
                client
                    .execute_with_timeout(MemoryOp::Health, Duration::from_millis(100))
                    .await,
                Ok(MemoryResult::Health(ServiceHealth::Ready))
            ) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    let spool = SpoolManager::new(config.spool_dir.clone());
    let path = spool.write_spool(&[event("codex", "live-spool")]).unwrap();
    let replayed = tokio::time::timeout(Duration::from_secs(4), async {
        while path.exists() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .is_ok();
    shutdown.shutdown();
    service_task.await.unwrap().unwrap();

    assert!(
        replayed,
        "pending hook events must drain while memoryd stays up"
    );
    let conn = rusqlite::Connection::open(&config.db_path).unwrap();
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM trajectory_events WHERE logical_key = 'live-spool'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn failed_event_keeps_spool_batch_for_retry() {
    let temp = tempdir().unwrap();
    let config = memory_v2::daemon_config(temp.path());
    let spool = SpoolManager::new(config.spool_dir.clone());
    let path = spool
        .write_spool(&[event("codex", "good"), event("invalid-harness", "bad")])
        .unwrap();

    run_startup(&config).await;

    assert!(path.exists(), "failed batch must survive startup replay");
    let db = DbHandle::open(&config.db_path).unwrap();
    let count: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM trajectory_events", [], |row| {
                row.get(0)
            })
            .map_err(|error| exec_memory_protocol::MemoryProtocolError::Internal(error.to_string()))
        })
        .await
        .unwrap();
    assert_eq!(count, 1, "earlier accepted events stay deduplicatable");
}

#[tokio::test]
async fn malformed_spool_file_is_preserved_without_blocking_other_files() {
    let temp = tempdir().unwrap();
    let config = memory_v2::daemon_config(temp.path());
    let spool = SpoolManager::new(config.spool_dir.clone());
    spool.ensure_dir().unwrap();
    let malformed = config.spool_dir.join("000-malformed.jsonl");
    fs::write(&malformed, b"not-json\n").unwrap();
    let good = spool.write_spool(&[event("codex", "good")]).unwrap();

    run_startup(&config).await;

    assert!(
        malformed.exists(),
        "malformed bytes need an explicit repair path"
    );
    assert!(
        !good.exists(),
        "a malformed file must not block independent batches"
    );
}

#[test]
fn hook_created_spool_is_private_even_when_directory_preexists() {
    let temp = tempdir().unwrap();
    let config = memory_v2::daemon_config(temp.path());
    fs::create_dir_all(&config.spool_dir).unwrap();
    fs::set_permissions(&config.spool_dir, fs::Permissions::from_mode(0o755)).unwrap();
    let spool = SpoolManager::new(config.spool_dir.clone());

    let path = spool.write_spool(&[event("codex", "private")]).unwrap();

    assert_eq!(
        fs::metadata(&config.spool_dir)
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o700,
        "the hook must tighten an existing spool directory"
    );
    assert_eq!(
        fs::metadata(path).unwrap().permissions().mode() & 0o777,
        0o600,
        "the spool batch itself must be private"
    );
}

#[test]
fn spool_reader_rejects_symlinked_batch() {
    let temp = tempdir().unwrap();
    let config = memory_v2::daemon_config(temp.path());
    let spool = SpoolManager::new(config.spool_dir.clone());
    spool.ensure_dir().unwrap();
    let outside = temp.path().join("outside.jsonl");
    fs::write(
        &outside,
        serde_json::to_vec(&event("codex", "outside")).unwrap(),
    )
    .unwrap();
    let link = config.spool_dir.join("linked.jsonl");
    symlink(&outside, &link).unwrap();

    assert!(SpoolManager::read_spool_file(&link).is_err());
    assert!(outside.exists(), "outside data must remain untouched");
}

#[test]
fn full_spool_returns_capacity_error_without_erasing_pending_batches() {
    let temp = tempdir().unwrap();
    let config = memory_v2::daemon_config(temp.path());
    let spool = SpoolManager::new(config.spool_dir.clone());
    spool.ensure_dir().unwrap();
    for index in 0..500 {
        fs::write(config.spool_dir.join(format!("{index:04}.jsonl")), b"\n").unwrap();
    }
    let oldest = config.spool_dir.join("0000.jsonl");

    let result = spool.write_spool(&[event("codex", "overflow")]);

    assert!(matches!(
        result,
        Err(MemoryProtocolError::StorageQuotaExceeded(_))
    ));
    assert!(
        oldest.exists(),
        "the oldest pending batch must not be pruned"
    );
    assert_eq!(spool.pending_files().unwrap().len(), 500);
}

#[test]
fn concurrent_hook_writers_cannot_exceed_spool_capacity() {
    let temp = tempdir().unwrap();
    let config = memory_v2::daemon_config(temp.path());
    let spool = Arc::new(SpoolManager::new(config.spool_dir.clone()));
    spool.ensure_dir().unwrap();
    for index in 0..499 {
        fs::write(config.spool_dir.join(format!("{index:04}.jsonl")), b"\n").unwrap();
    }
    let barrier = Arc::new(Barrier::new(8));
    let successes = std::thread::scope(|scope| {
        let handles = (0..8)
            .map(|index| {
                let spool = spool.clone();
                let barrier = barrier.clone();
                scope.spawn(move || {
                    barrier.wait();
                    spool.write_spool(&[event("codex", &format!("parallel-{index}"))])
                })
            })
            .collect::<Vec<_>>();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap().is_ok())
            .filter(|success| *success)
            .count()
    });

    assert_eq!(successes, 1);
    assert_eq!(spool.pending_files().unwrap().len(), 500);
}

#[path = "support/memory_v2.rs"]
mod memory_v2;
