//! RFC-B4: a stalled query or a panicking worker cannot wedge the database handle, and nothing
//! mutates after the handle is stopped. Each test injects the fault it is named for.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memoryd::db::containment::Drain;
use exec_memoryd::db::DbHandle;

/// Never finishes on its own: SQLite only stops it when it is interrupted.
const STALL: &str =
    "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT COUNT(*) FROM c";

async fn handle() -> (tempfile::TempDir, Arc<DbHandle>) {
    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(DbHandle::open(dir.path().join("exec.db")).unwrap());
    db.with_write(|c| {
        c.execute_batch("CREATE TABLE probe(x INTEGER)").unwrap();
        Ok(())
    })
    .await
    .unwrap();
    (dir, db)
}

async fn rows(db: &DbHandle) -> i64 {
    db.with_read(|c| {
        Ok(c.query_row("SELECT COUNT(*) FROM probe", [], |r| r.get(0))
            .unwrap())
    })
    .await
    .unwrap()
}

/// Starts a write that stalls, and returns once it is running inside SQLite.
async fn stalled_writer(
    db: &Arc<DbHandle>,
) -> tokio::task::JoinHandle<Result<i64, MemoryProtocolError>> {
    let running = Arc::new(AtomicBool::new(false));
    let flag = running.clone();
    let db = db.clone();
    let task = tokio::spawn(async move {
        db.with_write(move |c| {
            flag.store(true, Ordering::SeqCst);
            c.query_row(STALL, [], |r| r.get::<_, i64>(0))
                .map_err(|e| MemoryProtocolError::Internal(e.to_string()))
        })
        .await
    });
    let deadline = Instant::now() + Duration::from_secs(5);
    while !running.load(Ordering::SeqCst) {
        assert!(
            Instant::now() < deadline,
            "the stalled writer never started"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    task
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stalled_write_is_interrupted_and_the_handle_drains() {
    let (_dir, db) = handle().await;
    let stalled = stalled_writer(&db).await;
    let started = Instant::now();
    assert_eq!(db.quiesce(Duration::from_secs(5)), Drain::Clean);
    let outcome = stalled.await.unwrap();
    assert!(
        matches!(outcome, Err(MemoryProtocolError::ServiceUnavailable(_))),
        "an interrupted statement is reported as a stop the caller can retry, not an internal fault"
    );
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "stopping must not wait for the stall to end"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn work_queued_behind_a_stalled_writer_never_runs_after_the_stop() {
    let (_dir, db) = handle().await;
    let stalled = stalled_writer(&db).await;
    let ran = Arc::new(AtomicBool::new(false));
    let queued = {
        let (db, ran) = (db.clone(), ran.clone());
        tokio::spawn(async move {
            db.with_write(move |c| {
                ran.store(true, Ordering::SeqCst);
                c.execute("INSERT INTO probe VALUES (1)", []).unwrap();
                Ok(())
            })
            .await
        })
    };
    tokio::time::sleep(Duration::from_millis(50)).await; // it is now waiting for the writer lock
    assert_eq!(db.quiesce(Duration::from_secs(5)), Drain::Clean);
    let _ = stalled.await.unwrap();
    assert!(matches!(
        queued.await.unwrap(),
        Err(MemoryProtocolError::ServiceUnavailable(_))
    ));
    assert!(
        !ran.load(Ordering::SeqCst),
        "the queued closure must not even start"
    );
    db.containment().resume();
    assert_eq!(rows(&db).await, 0, "nothing leaked in after the stop");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stopped_handle_refuses_new_reads_and_writes_until_resumed() {
    let (_dir, db) = handle().await;
    assert_eq!(db.quiesce(Duration::from_secs(1)), Drain::Clean);
    assert!(matches!(
        db.with_write(|_| Ok(())).await,
        Err(MemoryProtocolError::ServiceUnavailable(_))
    ));
    assert!(matches!(
        db.with_read(|_| Ok(())).await,
        Err(MemoryProtocolError::ServiceUnavailable(_))
    ));
    db.containment().resume();
    db.with_write(|c| {
        c.execute("INSERT INTO probe VALUES (7)", []).unwrap();
        Ok(())
    })
    .await
    .unwrap();
    assert_eq!(rows(&db).await, 1);
    assert_eq!(db.containment().generation(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_closure_that_ignores_the_interrupt_still_cannot_write_after_the_deadline() {
    let (_dir, db) = handle().await;
    let started = Arc::new(AtomicBool::new(false));
    let task = {
        let (db, started) = (db.clone(), started.clone());
        tokio::spawn(async move {
            db.with_write(move |c| {
                started.store(true, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(400)); // no SQL running: nothing to interrupt
                c.execute("INSERT INTO probe VALUES (9)", [])
                    .map(|_| ())
                    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))
            })
            .await
        })
    };
    while !started.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(
        db.quiesce(Duration::from_millis(100)),
        Drain::TimedOut { still_running: 1 }
    );
    let late = task.await.unwrap();
    assert!(
        matches!(late, Err(MemoryProtocolError::ServiceUnavailable(_))),
        "the fenced write is denied and classified as a stop, not an internal fault"
    );
    db.containment().resume();
    assert_eq!(rows(&db).await, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stalled_read_is_interrupted_too() {
    let (_dir, db) = handle().await;
    let running = Arc::new(AtomicBool::new(false));
    let task = {
        let (db, flag) = (db.clone(), running.clone());
        tokio::spawn(async move {
            db.with_read(move |c| {
                flag.store(true, Ordering::SeqCst);
                c.query_row(STALL, [], |r| r.get::<_, i64>(0))
                    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))
            })
            .await
        })
    };
    while !running.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(db.quiesce(Duration::from_secs(5)), Drain::Clean);
    assert!(matches!(
        task.await.unwrap(),
        Err(MemoryProtocolError::ServiceUnavailable(_))
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_panicking_write_rolls_back_and_does_not_wedge_later_writes() {
    let (_dir, db) = handle().await;
    let crashed = db
        .with_write(|c| {
            let tx = c.transaction().unwrap();
            tx.execute("INSERT INTO probe VALUES (5)", []).unwrap();
            panic!("worker failure injected by the test");
            #[allow(unreachable_code)]
            Ok(())
        })
        .await;
    assert!(crashed.is_err(), "the panic is reported to the caller");
    assert_eq!(
        rows(&db).await,
        0,
        "the half-written transaction rolled back"
    );
    db.with_write(|c| {
        c.execute("INSERT INTO probe VALUES (6)", []).unwrap();
        Ok(())
    })
    .await
    .expect("the next write is not wedged by the poisoned lock");
    assert_eq!(rows(&db).await, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_graceful_stop_lets_a_short_write_commit_and_still_interrupts_a_stall() {
    let (_dir, db) = handle().await;
    let running = Arc::new(AtomicBool::new(false));
    let short = {
        let (db, flag) = (db.clone(), running.clone());
        tokio::spawn(async move {
            db.with_write(move |c| {
                flag.store(true, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(150));
                c.execute("INSERT INTO probe VALUES (3)", [])
                    .map(|_| ())
                    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))
            })
            .await
        })
    };
    while !running.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let drained = {
        let db = db.clone();
        tokio::task::spawn_blocking(move || {
            db.quiesce_gracefully(Duration::from_secs(2), Duration::from_secs(5))
        })
        .await
        .unwrap()
    };
    assert_eq!(drained, Drain::Clean);
    short
        .await
        .unwrap()
        .expect("a write already running when the stop began commits");
    db.containment().resume();
    assert_eq!(rows(&db).await, 1);

    let stalled = stalled_writer(&db).await;
    let started = Instant::now();
    let db2 = db.clone();
    let drained = tokio::task::spawn_blocking(move || {
        db2.quiesce_gracefully(Duration::from_millis(200), Duration::from_secs(5))
    })
    .await
    .unwrap();
    assert_eq!(drained, Drain::Clean);
    assert!(stalled.await.unwrap().is_err());
    assert!(
        started.elapsed() >= Duration::from_millis(200),
        "the grace period is honoured before interrupting"
    );
}
