//! REV-019: the idle queue worker waits on commits and deadlines instead of polling.

use std::sync::Arc;
use std::time::Duration;

use exec_memoryd::db::queries_source::upsert_source;
use exec_memoryd::db::{run_migrations, DbHandle};
use exec_memoryd::queue::idle::{self, IdlePlan, Woken, BACKSTOP};
use exec_memoryd::queue::store::*;
use exec_memoryd::shutdown::ShutdownSignal;
use tempfile::tempdir;

async fn database() -> (tempfile::TempDir, Arc<DbHandle>) {
    let tmp = tempdir().unwrap();
    let db = Arc::new(DbHandle::open(tmp.path().join("exec.db")).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();
        Ok(())
    })
    .await
    .unwrap();
    (tmp, db)
}

async fn source(db: &DbHandle) -> String {
    db.with_write(|conn| {
        upsert_source(
            conn,
            "cursor",
            "local_filesystem",
            "harness_cursor",
            true,
            "tools_and_output",
        )
    })
    .await
    .unwrap()
}

async fn plan(db: &DbHandle, now: i64) -> IdlePlan {
    db.with_read(move |conn| idle::plan(conn, now))
        .await
        .unwrap()
}

#[tokio::test]
async fn an_empty_queue_sleeps_for_the_backstop_only() {
    let (_tmp, db) = database().await;
    let plan = plan(&db, 1_000).await;
    assert!(!plan.has_work_now());
    assert_eq!(plan.next_at, None);
    assert_eq!(plan.sleep_for(1_000), BACKSTOP);
}

#[tokio::test]
async fn a_queued_job_is_work_now_and_a_backed_off_job_sets_the_deadline() {
    let (_tmp, db) = database().await;
    let src = source(&db).await;
    let job = db
        .with_write(move |conn| enqueue_reconcile(conn, &src, "test", 10))
        .await
        .unwrap();
    assert!(plan(&db, 1_000).await.eligible_now);

    let id = job.clone();
    db.with_write(move |conn| {
        conn.execute(
            "UPDATE sync_queue SET status = 'retry_wait', not_before = 1030 WHERE id = ?1",
            [&id],
        )
        .unwrap();
        Ok(())
    })
    .await
    .unwrap();
    let waiting = plan(&db, 1_000).await;
    assert!(!waiting.has_work_now());
    assert_eq!(waiting.next_at, Some(1_030));
    assert_eq!(waiting.sleep_for(1_000), Duration::from_secs(30));
    assert_eq!(waiting.sleep_for(1_029), Duration::from_secs(1));
    assert_eq!(
        waiting.sleep_for(2_000),
        Duration::ZERO,
        "a passed deadline never sleeps"
    );
}

#[tokio::test]
async fn an_expired_lease_is_due_and_a_live_lease_sets_the_deadline() {
    let (_tmp, db) = database().await;
    let src = source(&db).await;
    let job = db
        .with_write(move |conn| enqueue_reconcile(conn, &src, "test", 10))
        .await
        .unwrap();
    db.with_write(move |conn| {
        conn.execute(
            "UPDATE sync_queue SET status = 'leased', lease_owner = 'w', lease_expiry = 1100 WHERE id = ?1",
            [&job],
        )
        .unwrap();
        Ok(())
    })
    .await
    .unwrap();
    let live = plan(&db, 1_000).await;
    assert!(!live.has_work_now());
    assert_eq!(live.next_at, Some(1_100));
    assert!(plan(&db, 1_100).await.reclaim_due);
}

#[tokio::test]
async fn a_commit_that_lands_before_the_wait_is_never_lost() {
    let (_tmp, db) = database().await;
    let src = source(&db).await; // commits, so one permit is stored
    db.with_write(move |conn| enqueue_reconcile(conn, &src, "test", 10))
        .await
        .unwrap();
    let mut shutdown = ShutdownSignal::new();
    let woken = idle::wait(db.queue_wake(), &mut shutdown, Duration::from_secs(3_600)).await;
    assert_eq!(woken, Woken::Write);
}

#[tokio::test]
async fn a_failed_write_does_not_wake_the_worker() {
    let (_tmp, db) = database().await;
    // Consume the permit left by migrations.
    let mut shutdown = ShutdownSignal::new();
    assert_eq!(
        idle::wait(db.queue_wake(), &mut shutdown, Duration::from_secs(60)).await,
        Woken::Write
    );
    let failed: Result<(), _> = db
        .with_write(|_| {
            Err(exec_memory_protocol::errors::MemoryProtocolError::Internal(
                "no".into(),
            ))
        })
        .await;
    assert!(failed.is_err());
    assert_eq!(
        idle::wait(db.queue_wake(), &mut shutdown, Duration::from_millis(60)).await,
        Woken::Timer
    );
}

#[tokio::test]
async fn nothing_to_wait_for_ends_at_the_deadline_and_shutdown_ends_it_at_once() {
    let (_tmp, db) = database().await;
    let mut shutdown = ShutdownSignal::new();
    assert_eq!(
        idle::wait(db.queue_wake(), &mut shutdown, Duration::from_secs(60)).await,
        Woken::Write
    );
    assert_eq!(
        idle::wait(db.queue_wake(), &mut shutdown, Duration::from_millis(40)).await,
        Woken::Timer
    );
    shutdown.trigger();
    assert_eq!(
        idle::wait(db.queue_wake(), &mut shutdown, Duration::from_secs(3_600)).await,
        Woken::Shutdown
    );
}

#[tokio::test]
async fn the_running_worker_picks_up_a_job_enqueued_while_idle_and_stops_on_shutdown() {
    let (tmp, db) = database().await;
    let src = source(&db).await;
    let shutdown = ShutdownSignal::new();
    let worker = tokio::spawn(exec_memoryd::queue::run_queue_worker(
        db.clone(),
        tmp.path().to_path_buf(),
        shutdown.subscribe(),
    ));
    tokio::time::sleep(Duration::from_millis(100)).await; // the worker is now idle
    let job = db
        .with_write(move |conn| enqueue_reconcile(conn, &src, "test", 10))
        .await
        .unwrap();
    let mut finished = false;
    for _ in 0..200 {
        let id = job.clone();
        let status: String = db
            .with_read(move |conn| {
                conn.query_row(
                    "SELECT status FROM sync_queue WHERE id = ?1",
                    [&id],
                    |row| row.get(0),
                )
                .map_err(|e| {
                    exec_memory_protocol::errors::MemoryProtocolError::Internal(e.to_string())
                })
            })
            .await
            .unwrap();
        if status != "queued" {
            finished = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(finished, "the idle worker never leased the new job");
    shutdown.trigger();
    tokio::time::timeout(Duration::from_secs(2), worker)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn worker_housekeeping_writes_do_not_self_wake_or_collapse_lease_retry_backoff() {
    let (tmp, db) = database().await;
    db.with_write(|conn| {
        conn.execute_batch(
            "CREATE TABLE reclaim_calls(n INTEGER);
             INSERT INTO sync_queue (
               id, work_kind, source_id, reason, priority, status,
               attempt_count, max_attempts, not_before, lease_owner,
               lease_expiry, created_at, updated_at
             ) VALUES (
               'curation-1', 'curate_trajectory', NULL, 'test', 5, 'leased',
               1, 3, 0, 'dead-worker', 1, 0, 0
             );
             CREATE TRIGGER keep_expired_curation_lease AFTER UPDATE ON sync_queue
             WHEN NEW.work_kind = 'curate_trajectory' AND NEW.status = 'queued'
             BEGIN
               INSERT INTO reclaim_calls(n) VALUES (1);
               UPDATE sync_queue SET status = 'leased', lease_expiry = 1 WHERE id = NEW.id;
             END;",
        )
        .unwrap();
        Ok(())
    })
    .await
    .unwrap();

    // Drain the initial permit from setup writes before launching the worker.
    let mut drain_sig = ShutdownSignal::new();
    let _ = idle::wait(db.queue_wake(), &mut drain_sig, Duration::from_millis(20)).await;

    let shutdown = ShutdownSignal::new();
    let worker = tokio::spawn(exec_memoryd::queue::run_queue_worker(
        db.clone(),
        tmp.path().to_path_buf(),
        shutdown.subscribe(),
    ));

    // Wait until the first reclaim runs, then poke `queue_wake` as an unrelated
    // ingest commit would while the worker sits in `LEASE_RETRY` (1s) backoff.
    tokio::time::sleep(Duration::from_millis(60)).await;
    db.queue_wake().notify_one();
    tokio::time::sleep(Duration::from_millis(60)).await;
    db.queue_wake().notify_one();
    tokio::time::sleep(Duration::from_millis(100)).await;

    let attempts: i64 = db
        .with_read(|conn| {
            Ok(conn
                .query_row("SELECT COUNT(*) FROM reclaim_calls", [], |r| r.get(0))
                .unwrap())
        })
        .await
        .unwrap();

    shutdown.trigger();
    tokio::time::timeout(Duration::from_secs(2), worker)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(
        attempts, 1,
        "worker bookkeeping writes and unrelated queue_wake signals must not spin LEASE_RETRY in 0ms"
    );
}
