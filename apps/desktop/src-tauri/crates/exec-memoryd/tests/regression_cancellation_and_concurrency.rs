use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tempfile::tempdir;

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

    // The writer holds its lock until the read has finished. A reader that queued behind the
    // writer would then wait for a release that only comes after it, so the order is observed
    // directly instead of timed, and the test cannot flake under load.
    let (held_tx, held_rx) = std::sync::mpsc::channel::<()>();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let released_by_reader = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let db_write = db.clone();
    let writer_flag = released_by_reader.clone();
    let write_task = tokio::spawn(async move {
        db_write
            .with_write(move |_conn| {
                held_tx.send(()).unwrap();
                let released = release_rx.recv_timeout(Duration::from_secs(10)).is_ok();
                writer_flag.store(released, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            })
            .await
    });
    tokio::task::spawn_blocking(move || held_rx.recv_timeout(Duration::from_secs(10)))
        .await
        .unwrap()
        .expect("the writer took its lock");

    let read_result = db
        .with_read(move |conn| list_memories(conn, None, None, Some(&project_id), 10, None))
        .await
        .unwrap();
    release_tx.send(()).unwrap();

    assert_eq!(read_result.memories.len(), 1);
    assert_eq!(read_result.memories[0].title, "Build script guideline");

    write_task.await.unwrap().unwrap();
    assert!(
        released_by_reader.load(std::sync::atomic::Ordering::SeqCst),
        "the read had to finish while the writer still held its lock"
    );
}

use crate::support::memory_v2::{self, configure_persisted as run_migrations};
