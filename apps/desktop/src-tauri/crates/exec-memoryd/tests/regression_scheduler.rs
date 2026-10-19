//! Regression test for REV-032: Periodic synchronization scheduling with controlled time.

use std::fs;
use std::sync::Arc;
use tempfile::tempdir;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memoryd::db::DbHandle;
use exec_memoryd::sources::scheduler::scan_all_sources_at;

#[tokio::test]
async fn test_periodic_sync_scheduling_controlled_time() {
    const ISOLATED: &str = "EXEC_SCHEDULER_TEST_ISOLATED";
    if std::env::var_os(ISOLATED).is_none() {
        // Discovery overrides belong to the agent running Cargo, not this fixture.
        let mut child = std::process::Command::new(std::env::current_exe().unwrap());
        child
            .args([
                "--exact",
                "test_periodic_sync_scheduling_controlled_time",
                "--nocapture",
            ])
            .env(ISOLATED, "1");
        for variable in [
            "CODEX_HOME",
            "PI_CODING_AGENT_SESSION_DIR",
            "PRIME_AGENT_CODING_AGENT_DIR",
            "KIMI_CODE_HOME",
            "GROK_HOME",
            "HERMES_HOME",
        ] {
            child.env_remove(variable);
        }
        assert!(
            child.status().unwrap().success(),
            "isolated scheduler test failed"
        );
        return;
    }

    let tmp = tempdir().unwrap();
    let root = fs::canonicalize(tmp.path()).unwrap();
    let home = root.join("home");
    let claude_projects = home.join(".claude").join("projects");
    fs::create_dir_all(&claude_projects).unwrap();

    let config = memory_v2::daemon_config(&root);
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).map_err(|e| MemoryProtocolError::Internal(e.to_string()))
    })
    .await
    .unwrap();

    let t0 = 1_700_000_000;

    // 1. Initial pass: automatic_startup_sync should be enqueued
    scan_all_sources_at(&db, &home, t0).await.unwrap();

    let (job_count, startup_reason): (i64, String) = db
        .with_read(|conn| {
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sync_queue WHERE status = 'queued'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            let reason: String = conn
                .query_row(
                    "SELECT reason FROM sync_queue WHERE status = 'queued' LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            Ok((count, reason))
        })
        .await
        .unwrap();

    assert_eq!(job_count, 1, "Exactly one startup job should be queued");
    assert_eq!(startup_reason, "automatic_startup_sync");

    // Verify source_status timing after startup
    let (attempt_t0, checked_t0): (Option<i64>, Option<i64>) = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT last_attempt_at, last_checked_at FROM source_status WHERE source_id IN (
                    SELECT id FROM sources WHERE harness_id = 'claude_code'
                )",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))
        })
        .await
        .unwrap();

    assert_eq!(attempt_t0, Some(t0));
    assert_eq!(checked_t0, Some(t0));

    // Simulate completion of the startup sync job
    db.with_write(|conn| {
        conn.execute("UPDATE sync_queue SET status = 'completed'", [])
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        Ok(())
    })
    .await
    .unwrap();

    // 2. Scan at t0 + 60 seconds (1 minute pass): must NOT queue a job, and must preserve last_attempt_at
    scan_all_sources_at(&db, &home, t0 + 60).await.unwrap();

    let queued_60: i64 = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM sync_queue WHERE status = 'queued'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))
        })
        .await
        .unwrap();
    assert_eq!(queued_60, 0, "No new job should be queued after 60s");

    let (attempt_60, checked_60): (Option<i64>, Option<i64>) = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT last_attempt_at, last_checked_at FROM source_status WHERE source_id IN (
                    SELECT id FROM sources WHERE harness_id = 'claude_code'
                )",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))
        })
        .await
        .unwrap();

    assert_eq!(
        attempt_60,
        Some(t0),
        "last_attempt_at must not be overwritten by discovery"
    );
    assert_eq!(
        checked_60,
        Some(t0 + 60),
        "last_checked_at must be updated to current scan"
    );

    // 3. Scan at t0 + 899 seconds (14m 59s): must STILL NOT queue a job
    scan_all_sources_at(&db, &home, t0 + 899).await.unwrap();

    let queued_899: i64 = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM sync_queue WHERE status = 'queued'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))
        })
        .await
        .unwrap();
    assert_eq!(queued_899, 0, "No new job before 15 minutes");

    // 4. Scan at t0 + 900 seconds (exactly 15m): periodic_background_sync MUST be enqueued
    scan_all_sources_at(&db, &home, t0 + 900).await.unwrap();

    let (queued_900, periodic_reason): (i64, String) = db
        .with_read(|conn| {
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sync_queue WHERE status = 'queued'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            let reason: String = conn
                .query_row(
                    "SELECT reason FROM sync_queue WHERE status = 'queued' ORDER BY created_at DESC LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            Ok((count, reason))
        })
        .await
        .unwrap();

    assert_eq!(queued_900, 1, "Exactly one periodic sync job at 15 minutes");
    assert_eq!(periodic_reason, "periodic_background_sync");

    let (attempt_900, checked_900): (Option<i64>, Option<i64>) = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT last_attempt_at, last_checked_at FROM source_status WHERE source_id IN (
                    SELECT id FROM sources WHERE harness_id = 'claude_code'
                )",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))
        })
        .await
        .unwrap();

    assert_eq!(
        attempt_900,
        Some(t0 + 900),
        "last_attempt_at must be updated on periodic sync enqueue"
    );
    assert_eq!(checked_900, Some(t0 + 900));

    // 5. Scan at t0 + 901 seconds: must NOT enqueue a duplicate
    scan_all_sources_at(&db, &home, t0 + 901).await.unwrap();

    let queued_901: i64 = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM sync_queue WHERE status = 'queued'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))
        })
        .await
        .unwrap();
    assert_eq!(queued_901, 1, "Must not queue duplicate job");
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
