//! Regression tests for REV-045: Source terminal failure health reporting and coverage preservation.

use std::sync::Arc;
use tempfile::tempdir;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::types::{CoverageLevel, SourceStatusKind};
use exec_memoryd::db::queries_source::{list_sources, update_source_status, upsert_source};
use exec_memoryd::db::DbHandle;
use exec_memoryd::queue::lifecycle::fail_or_retry_job;
use exec_memoryd::queue::store::{enqueue_reconcile, lease_next_job, QueueLane};

#[tokio::test]
async fn test_terminal_reconciliation_failure_persists_degraded_and_preserves_coverage() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).map_err(|e| MemoryProtocolError::Internal(e.to_string()))
    })
    .await
    .unwrap();

    // 1. Create a source with previous successful coverage
    let (src_id, _harness_id) = db
        .with_write(|conn| {
            let id = upsert_source(
                conn,
                "hermes",
                "local_file",
                "hermes_fp",
                true,
                "tools_and_output",
            )?;
            // Simulate previous successful sync
            update_source_status(
                conn,
                &id,
                "healthy",
                Some(1000),
                Some(1000),
                "complete",
                None,
                Some(10),
                Some(50),
                Some(2048),
                Some(1000),
            )?;
            Ok((id, "hermes".to_string()))
        })
        .await
        .unwrap();

    // Verify initial healthy state with complete coverage
    let initial_sources = db.with_read(list_sources).await.unwrap();
    let initial_source = initial_sources.iter().find(|s| s.id == src_id).unwrap();
    assert_eq!(initial_source.status, SourceStatusKind::Healthy);
    assert_eq!(initial_source.coverage, CoverageLevel::Complete);
    assert_eq!(initial_source.diagnostic_code, None);

    // 2. Enqueue a reconcile job for this source
    let job_id = db
        .with_write({
            let sid = src_id.clone();
            move |conn| enqueue_reconcile(conn, &sid, "test_failure_reconcile", 10)
        })
        .await
        .unwrap();

    // 3. Lease the job
    let leased = db
        .with_write(|conn| lease_next_job(conn, "test_worker", 60, QueueLane::Sync))
        .await
        .unwrap();
    assert!(leased.is_some());
    assert_eq!(leased.as_ref().unwrap().id, job_id);

    // Set max_attempts to 1 so the next failure is terminal
    db.with_write({
        let jid = job_id.clone();
        move |conn| {
            conn.execute(
                "UPDATE sync_queue SET max_attempts = 1 WHERE id = ?1",
                rusqlite::params![jid],
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            Ok(())
        }
    })
    .await
    .unwrap();

    // 4. Fail the job terminally with an unsupported schema error
    let retrying = db
        .with_write({
            let jid = job_id.clone();
            move |conn| {
                fail_or_retry_job(
                    conn,
                    &jid,
                    "Unsupported schema version: Hermes table 'messages' lacks a supported timestamp column",
                )
            }
        })
        .await
        .unwrap();

    assert!(!retrying, "Job should have failed terminally");

    // 5. Verify source status in the visible sources list
    let updated_sources = db.with_read(list_sources).await.unwrap();
    let updated_source = updated_sources.iter().find(|s| s.id == src_id).unwrap();

    // Status MUST be Degraded
    assert_eq!(
        updated_source.status,
        SourceStatusKind::Degraded,
        "Permanently failed reconcile MUST change source status to Degraded"
    );

    // Diagnostic code MUST identify the failure reason
    assert_eq!(
        updated_source.diagnostic_code.as_deref(),
        Some("unsupported_schema"),
        "Diagnostic code must reflect the terminal failure reason"
    );

    // Coverage MUST preserve the last successful coverage (Complete), NEVER downgraded to Unavailable or reported as complete failure
    assert_eq!(
        updated_source.coverage,
        CoverageLevel::Complete,
        "Last successful coverage MUST be preserved upon terminal failure"
    );

    // 6. Test a source with NO prior successful coverage: must report unavailable coverage and degraded status
    let src2_id = db
        .with_write(|conn| {
            upsert_source(conn, "pi", "local_file", "pi_fp", true, "tools_and_output")
        })
        .await
        .unwrap();

    let job2_id = db
        .with_write({
            let sid = src2_id.clone();
            move |conn| enqueue_reconcile(conn, &sid, "test_never_synced_failure", 10)
        })
        .await
        .unwrap();

    let leased2 = db
        .with_write(|conn| lease_next_job(conn, "test_worker_2", 60, QueueLane::Sync))
        .await
        .unwrap();
    assert_eq!(leased2.unwrap().id, job2_id);

    db.with_write({
        let jid = job2_id.clone();
        move |conn| {
            conn.execute(
                "UPDATE sync_queue SET max_attempts = 1 WHERE id = ?1",
                rusqlite::params![jid],
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            fail_or_retry_job(
                conn,
                &jid,
                "Corrupt session record at offset 0: invalid magic",
            )
        }
    })
    .await
    .unwrap();

    let sources2 = db.with_read(list_sources).await.unwrap();
    let source2 = sources2.iter().find(|s| s.id == src2_id).unwrap();

    assert_eq!(source2.status, SourceStatusKind::Degraded);
    assert_eq!(
        source2.coverage,
        CoverageLevel::Unavailable,
        "Source without prior coverage must NOT report Complete when failed"
    );
    assert_eq!(source2.diagnostic_code.as_deref(), Some("corrupt_record"));
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
