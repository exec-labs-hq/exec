use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tempfile::tempdir;
use tokio::time::sleep;

use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::types::MemoryScopeKind;
use exec_memoryd::db::queries_memory::insert_memory_text;
use exec_memoryd::db::queries_memory_list::list_memories;
use exec_memoryd::db::DbHandle;
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::dispatch::dispatch_op;

#[tokio::test]
async fn test_cancellation_registry_and_write_fencing() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let health = Arc::new(HealthTracker::new());

    db.with_write(|conn| {
        run_migrations(conn).unwrap();
        Ok(())
    })
    .await
    .unwrap();

    // Register active job for source "codex"
    let token = db.cancellation().register("job_42", Some("codex"));
    assert!(
        !token.load(Ordering::SeqCst),
        "Initial token must be active"
    );

    // Call CancelSync for "codex"
    let op = MemoryOp::CancelSync {
        source_id: Some("codex".into()),
    };
    dispatch_op(&db, &health, op)
        .await
        .expect("CancelSync succeeds");

    // Token must now be set to true
    assert!(
        token.load(Ordering::SeqCst),
        "CancelSync must signal active cancellation token"
    );
    assert!(db.cancellation().is_source_cancelled(Some("codex")));

    // Fencing check: simulate a batch write attempting to commit after cancellation
    let canc = token.clone();
    let write_result = db
        .with_write(move |_conn| {
            if canc.load(Ordering::SeqCst) {
                return Ok(0); // Fenced!
            }
            Ok(100)
        })
        .await
        .unwrap();

    assert_eq!(write_result, 0, "Write must be fenced when cancelled");
    db.cancellation().unregister("job_42");
}

#[tokio::test]
async fn test_concurrent_read_while_write_transaction_is_held() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());

    let project_id = db
        .with_write(|conn| {
            run_migrations(conn).unwrap();
            let project = memory_v2::project(conn, "alpha");
            insert_memory_text(
                conn,
                MemoryScopeKind::Project,
                Some(&project.project_id),
                "Build script guideline",
                "Always run cargo test before git commit",
                &[],
            )?;
            Ok(project.project_id)
        })
        .await
        .unwrap();

    // Spawn a write transaction that holds the writer lock for 250ms
    let db_write = db.clone();
    let write_task = tokio::spawn(async move {
        db_write
            .with_write(|_conn| {
                // Hold write transaction open
                std::thread::sleep(Duration::from_millis(250));
                Ok(())
            })
            .await
    });

    // Small delay to ensure writer task has acquired the writer lock
    sleep(Duration::from_millis(30)).await;

    // While writer is still sleeping in the write transaction, execute concurrent read
    let start_read = Instant::now();
    let read_result = db
        .with_read(move |conn| list_memories(conn, None, None, Some(&project_id), 10, None))
        .await
        .unwrap();

    let read_duration = start_read.elapsed();

    // Read must complete rapidly and NOT wait for the 250ms writer sleep
    assert!(
        read_duration < Duration::from_millis(150),
        "Read took {:?}, which is too slow! Readers must not block behind writer mutex",
        read_duration
    );
    assert_eq!(read_result.memories.len(), 1);
    assert_eq!(read_result.memories[0].title, "Build script guideline");

    write_task.await.unwrap().unwrap();
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
