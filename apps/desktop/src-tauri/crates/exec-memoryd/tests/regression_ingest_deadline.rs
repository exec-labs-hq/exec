//! `deadline_ms` is the caller's wait limit, not a cancellation guarantee.
//!
//! - A write that has not begun when the deadline passes never happens, and the
//!   answer is `Timeout`: that error always means nothing was written.
//! - A write that began in time finishes and reports its real result, even
//!   after the caller stopped waiting. The caller cannot know, so it retries,
//!   and ingest deduplicates by `logical_key` so the retry is harmless.

use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_memory_protocol::frames::{read_frame, write_frame};
use exec_memory_protocol::{
    MemoryOp, MemoryProtocolError, MemoryRequest, MemoryResponse, RawIngestEvent,
    MEMORY_PROTOCOL_VERSION,
};
use exec_memoryd::config::MemoryConfig;
use exec_memoryd::db::DbHandle;
use exec_memoryd::ingest::envelope::IngestEventEnvelope;
use exec_memoryd::ingest::pipeline::ingest_single_event;
use exec_memoryd::server::ingest::handle_ingest_req_before;
use exec_memoryd::server::run_ingest_server;
use exec_memoryd::shutdown::ShutdownSignal;
use tempfile::tempdir;
use tokio::net::UnixStream;

const KEY: &str = "deadline-event-1";

fn raw_event() -> RawIngestEvent {
    RawIngestEvent {
        logical_key: KEY.into(),
        sequence: 1,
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

fn batch() -> MemoryOp {
    MemoryOp::SubmitBatch {
        harness_id: "codex".into(),
        native_session_id: "deadline-session".into(),
        project_id: None,
        events: vec![raw_event()],
    }
}

/// The envelope the hook spools for the same event it sent over the socket.
fn spooled() -> IngestEventEnvelope {
    IngestEventEnvelope {
        harness_id: "codex".into(),
        native_session_id: "deadline-session".into(),
        logical_key: KEY.into(),
        event_kind: "message".into(),
        sequence: 1,
        occurred_at: 1_700_000_000,
        role: Some("user".into()),
        tool_name: None,
        content: Some("A small observation".into()),
        result_summary: None,
        metadata: None,
        workspace_root: None,
        project_id: None,
        outcome: None,
    }
}

async fn fixture() -> (tempfile::TempDir, MemoryConfig, Arc<DbHandle>) {
    let temp = tempdir().unwrap();
    let config = memory_v2::daemon_config(temp.path());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).map_err(|error| MemoryProtocolError::Internal(error.to_string()))
    })
    .await
    .unwrap();
    (temp, config, db)
}

async fn events(db: &Arc<DbHandle>) -> i64 {
    db.with_read(|conn| {
        conn.query_row("SELECT COUNT(*) FROM trajectory_events", [], |row| {
            row.get(0)
        })
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))
    })
    .await
    .unwrap()
}

/// Occupies the single writer for `hold`, like a long transaction would.
fn hold_writer(db: &Arc<DbHandle>, hold: Duration) -> tokio::task::JoinHandle<()> {
    let db = db.clone();
    let (ready_tx, ready_rx) = std::sync::mpsc::channel();
    let task = tokio::task::spawn_blocking(move || {
        db.with_writer(|_| {
            ready_tx.send(()).unwrap();
            std::thread::sleep(hold);
        })
    });
    ready_rx.recv().unwrap();
    task
}

async fn replay_spooled_event(db: &Arc<DbHandle>) -> bool {
    db.with_write(|conn| {
        ingest_single_event(conn, &spooled(), None, "user").map(|stored| stored.is_some())
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn a_write_that_cannot_start_before_the_deadline_never_happens() {
    let (_temp, _config, db) = fixture().await;
    let writer = hold_writer(&db, Duration::from_millis(300));

    let result = handle_ingest_req_before(
        &db,
        None,
        batch(),
        Instant::now() + Duration::from_millis(50),
    )
    .await;
    writer.await.unwrap();

    assert!(
        matches!(result, Err(MemoryProtocolError::Timeout(_))),
        "{result:?}"
    );
    assert_eq!(
        events(&db).await,
        0,
        "Timeout must mean nothing was written"
    );
    // The caller's retry (the spool replay) stores it exactly once.
    assert!(replay_spooled_event(&db).await);
    assert!(!replay_spooled_event(&db).await);
    assert_eq!(events(&db).await, 1);
}

#[tokio::test]
async fn a_write_that_started_in_time_finishes_and_reports_success_after_the_deadline() {
    let (_temp, _config, db) = fixture().await;
    let deadline = Instant::now() + Duration::from_millis(50);

    let result = db
        .with_write_before(deadline, |conn| {
            std::thread::sleep(Duration::from_millis(250)); // still running past the deadline
            ingest_single_event(conn, &spooled(), None, "user").map(|_| "committed")
        })
        .await;

    assert_eq!(
        result.unwrap(),
        "committed",
        "a started write is not failed"
    );
    assert!(Instant::now() > deadline);
    assert_eq!(events(&db).await, 1);
}

async fn connect(config: &MemoryConfig) -> UnixStream {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(stream) = UnixStream::connect(&config.ingest_socket_path).await {
                break stream;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap()
}

fn request(id: &str, deadline_ms: u64) -> Vec<u8> {
    serde_json::to_vec(&MemoryRequest {
        version: MEMORY_PROTOCOL_VERSION,
        request_id: id.into(),
        deadline_ms,
        op: batch(),
    })
    .unwrap()
}

#[tokio::test]
async fn over_the_socket_an_expired_request_answers_timeout_and_writes_nothing() {
    let (_temp, config, db) = fixture().await;
    let shutdown = ShutdownSignal::new();
    let (socket, signal, server_db) = (
        config.ingest_socket_path.clone(),
        shutdown.subscribe(),
        db.clone(),
    );
    let server =
        tokio::spawn(async move { run_ingest_server(&socket, server_db, None, signal).await });
    let mut stream = connect(&config).await;
    let writer = hold_writer(&db, Duration::from_millis(400));

    write_frame(&mut stream, &request("expired", 100))
        .await
        .unwrap();
    let response: MemoryResponse =
        serde_json::from_slice(&read_frame(&mut stream).await.unwrap()).unwrap();
    writer.await.unwrap();
    shutdown.shutdown();
    server.await.unwrap().unwrap();

    assert_eq!(response.request_id, "expired");
    assert!(matches!(
        response.result,
        Err(MemoryProtocolError::Timeout(_))
    ));
    assert_eq!(events(&db).await, 0);
}

/// The hook's real failure mode: it stops waiting and spools the event while
/// the server goes on to commit the same event.
#[tokio::test]
async fn over_the_socket_a_caller_that_left_still_has_its_write_commit_once() {
    let (_temp, config, db) = fixture().await;
    let shutdown = ShutdownSignal::new();
    let (socket, signal, server_db) = (
        config.ingest_socket_path.clone(),
        shutdown.subscribe(),
        db.clone(),
    );
    let server =
        tokio::spawn(async move { run_ingest_server(&socket, server_db, None, signal).await });
    let mut stream = connect(&config).await;

    write_frame(&mut stream, &request("left", 3_000))
        .await
        .unwrap();
    drop(stream); // the hook hit its own wait limit and went away

    tokio::time::timeout(Duration::from_secs(5), async {
        while events(&db).await == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the server finishes a write whose caller left");
    assert!(
        !replay_spooled_event(&db).await,
        "the spool replay of the same event is deduplicated"
    );
    shutdown.shutdown();
    server.await.unwrap().unwrap();
    assert_eq!(events(&db).await, 1);
}

#[tokio::test]
async fn a_zero_deadline_is_still_refused() {
    let (_temp, config, db) = fixture().await;
    let shutdown = ShutdownSignal::new();
    let (socket, signal, server_db) = (
        config.ingest_socket_path.clone(),
        shutdown.subscribe(),
        db.clone(),
    );
    let server =
        tokio::spawn(async move { run_ingest_server(&socket, server_db, None, signal).await });
    let mut stream = connect(&config).await;
    write_frame(&mut stream, &request("zero", 0)).await.unwrap();
    let response: MemoryResponse =
        serde_json::from_slice(&read_frame(&mut stream).await.unwrap()).unwrap();
    shutdown.shutdown();
    server.await.unwrap().unwrap();
    assert!(matches!(
        response.result,
        Err(MemoryProtocolError::InvalidRequest(_))
    ));
    assert_eq!(events(&db).await, 0);
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
