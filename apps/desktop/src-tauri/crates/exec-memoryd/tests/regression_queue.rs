//! Regression tests for REV-018: Queue lease backoff, terminal job pruning, and cancellation preservation.

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memoryd::db::queries_source::upsert_source;
use exec_memoryd::db::DbHandle;
use exec_memoryd::queue::store::*;
use std::sync::Arc;
use tempfile::tempdir;

#[tokio::test]
async fn test_retry_wait_leasing_and_backoff() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();

        let src_id = upsert_source(
            conn,
            "cursor",
            "local_filesystem",
            "harness_cursor",
            true,
            "tools_and_output",
        )?;

        let job_id = enqueue_reconcile(conn, &src_id, "test_sync", 10)?;

        // 1. Lease the job
        let leased = lease_next_job(conn, "worker_1", 30, QueueLane::Sync)?.expect("job leased");
        assert_eq!(leased.id, job_id);

        // 2. Mark as failed with backoff (fail_or_retry_job sets status = retry_wait, not_before = now + backoff)
        let now = chrono::Utc::now().timestamp();
        let retrying = fail_or_retry_job(conn, &job_id, "NETWORK_ERROR")?;
        assert!(retrying, "Job should be scheduled for retry_wait");

        // 3. Trying to lease right now must return None (backed off)
        let immediate_lease = lease_next_job(conn, "worker_2", 30, QueueLane::Sync)?;
        assert!(
            immediate_lease.is_none(),
            "Job in retry_wait must NOT be leased before not_before"
        );

        // 4. Manually advance not_before into the past to simulate elapsed backoff
        conn.execute(
            "UPDATE sync_queue SET not_before = ?1 WHERE id = ?2",
            rusqlite::params![now - 1, job_id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        // 5. Now it MUST be leasable
        let ready_lease = lease_next_job(conn, "worker_3", 30, QueueLane::Sync)?
            .expect("should lease after backoff");
        assert_eq!(ready_lease.id, job_id);
        assert_eq!(ready_lease.attempt_count, 1);

        Ok(())
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn test_prune_terminal_jobs_retention() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();

        let src_id = upsert_source(
            conn,
            "codex",
            "local_filesystem",
            "harness_codex",
            true,
            "tools_and_output",
        )?;

        // Run and complete Job 1
        let job1 = enqueue_reconcile(conn, &src_id, "run_1", 10)?;
        lease_next_job(conn, "w", 30, QueueLane::Sync)?;
        complete_job(conn, &job1)?;

        // Run and complete Job 2
        let job2 = enqueue_reconcile(conn, &src_id, "run_2", 10)?;
        lease_next_job(conn, "w", 30, QueueLane::Sync)?;
        complete_job(conn, &job2)?;

        // complete_job automatically prunes terminal jobs, retaining 1 per source
        let count_after: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sync_queue WHERE source_id = ?1 AND status = 'complete'",
                rusqlite::params![src_id],
                |r| r.get(0),
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        assert_eq!(
            count_after, 1,
            "Exactly 1 latest terminal job retained per source"
        );

        // Explicit prune test with count 0 deletes all
        let pruned = prune_terminal_jobs(conn, Some(&src_id), 0)?;
        assert_eq!(
            pruned, 1,
            "Explicit pruning should delete remaining terminal job"
        );

        Ok(())
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn test_cancelled_jobs_not_overwritten_by_worker() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();

        let src_id = upsert_source(
            conn,
            "claude_code",
            "local_filesystem",
            "harness_claude_code",
            true,
            "tools_and_output",
        )?;

        let job_id = enqueue_reconcile(conn, &src_id, "sync", 10)?;
        lease_next_job(conn, "worker_late", 30, QueueLane::Sync)?;

        // User cancels the sync while worker is processing
        cancel_jobs(conn, Some(&src_id))?;

        // Worker finishes and attempts to mark job complete
        complete_job(conn, &job_id)?;

        // Status must remain cancelled!
        let status: String = conn
            .query_row(
                "SELECT status FROM sync_queue WHERE id = ?1",
                rusqlite::params![job_id],
                |r| r.get(0),
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        assert_eq!(
            status, "cancelled",
            "Job status must stay cancelled and never be overwritten"
        );

        Ok(())
    })
    .await
    .unwrap();
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
