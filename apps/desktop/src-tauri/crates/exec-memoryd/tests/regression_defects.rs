//! Fail-before-fix regression tests for Local Agent Memory Layer defects diagnosed in Section 0.3.

use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::types::MemoryScopeKind;
use exec_memoryd::db::queries_memory::insert_memory_text;
use exec_memoryd::db::queries_source::{list_sources, upsert_source};
use exec_memoryd::db::queries_trajectory::{
    insert_or_get_trajectory, list_trajectories, TrajectoryFilter,
};
use exec_memoryd::db::DbHandle;
use exec_memoryd::health::HealthTracker;
use exec_memoryd::queue::store::*;
use exec_memoryd::search::execute_search;
use exec_memoryd::server::dispatch::dispatch_op;
use exec_memoryd::sources::scheduler::scan_all_sources;
use std::sync::Arc;
use tempfile::tempdir;

#[tokio::test]
async fn test_defect_dispatch_start_import_not_unsupported() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();
        // Insert a dummy source
        upsert_source(
            conn,
            "claude_code",
            "local_filesystem",
            "harness_claude_code",
            true,
            "tools_and_output",
        )?;
        Ok(())
    })
    .await
    .unwrap();

    let health = Arc::new(HealthTracker::new());
    let op = MemoryOp::StartImport {
        source_id: "harness_claude_code".into(),
    };
    let res = dispatch_op(&db, &health, op).await;

    // Defect 2: StartImport currently returns InvalidRequest("Unsupported operation")
    match res {
        Err(exec_memory_protocol::errors::MemoryProtocolError::InvalidRequest(msg))
            if msg.contains("Unsupported operation") =>
        {
            panic!(
                "FAIL (proven before fix): StartImport fell through to 'Unsupported operation'!"
            );
        }
        _ => {
            // It should be handled (either success or not found, but NOT unsupported operation)
        }
    }
}

#[tokio::test]
async fn test_defect_source_scan_does_not_overwrite_user_disabled_preference() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let source_id = db
        .with_write(|conn| {
            run_migrations(conn).unwrap();
            // User explicitly disabled this source
            let id = upsert_source(
                conn,
                "claude_code",
                "local_filesystem",
                "harness_claude_code",
                false,
                "tools_and_output",
            )?;
            Ok(id)
        })
        .await
        .unwrap();

    // Now run background scanner
    let fake_home = tmp.path().join("fake_home");
    std::fs::create_dir_all(&fake_home).unwrap();
    scan_all_sources(&db, &fake_home).await.unwrap();

    // Verify source enabled preference was preserved
    let sources = db.with_read(list_sources).await.unwrap();

    let s = sources
        .into_iter()
        .find(|src| src.id == source_id)
        .expect("source found");

    // Defect 9: scan_all_sources unconditionally upserts with enabled = true, overwriting user preference
    assert!(
        !s.enabled,
        "Scan must not overwrite user's disabled preference!"
    );
}

#[tokio::test]
async fn test_queue_coalescing_and_crash_recovery() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();
        // Insert dummy source
        let src_id = upsert_source(
            conn,
            "droid",
            "local_filesystem",
            "harness_droid",
            true,
            "tools_and_output",
        )?;

        // Enqueue job 1
        let job1 = enqueue_reconcile(conn, &src_id, "first_trigger", 5)?;

        // Enqueue job 2 for same source (should coalesce!)
        let job2 = enqueue_reconcile(conn, &src_id, "second_trigger", 20)?;
        assert_eq!(
            job1, job2,
            "Jobs for same source must coalesce into same ID!"
        );

        // Lease job with 0 duration so lease immediately expires
        let leased =
            lease_next_job(conn, "test_worker", 0, QueueLane::Sync)?.expect("job should be leased");
        assert_eq!(leased.priority, 20, "Coalescing should bump priority to 20");

        // Simulate crash recovery: reclaim expired leases
        let reclaimed = reclaim_expired_leases(conn)?;
        assert_eq!(
            reclaimed, 1,
            "Expired lease must be reclaimed back to queued"
        );

        // Job should be eligible for lease again
        let re_leased = lease_next_job(conn, "new_worker", 60, QueueLane::Sync)?
            .expect("should be leased after recovery");
        assert_eq!(re_leased.id, job1);

        Ok(())
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn test_trajectories_without_project_id_visible() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();

        // Create trajectory with project_id = None (historical imported session)
        insert_or_get_trajectory(
            conn,
            "test_user",
            "antigravity",
            "session_xyz",
            None,
            "path_hash_1",
            1000,
            "complete",
            "Imported historical session",
        )?;

        // Query without project_id filter (All projects)
        let (trajs, _) = list_trajectories(conn, &TrajectoryFilter::default(), 10, None)?;
        assert_eq!(
            trajs.len(),
            1,
            "Historical trajectory without project_id must be returned!"
        );
        assert_eq!(trajs[0].native_session_id, "session_xyz");

        Ok(())
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn test_project_scoped_memory_isolation() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();

        let project_a = memory_v2::project(conn, "project-a");
        let project_b = memory_v2::project(conn, "project-b");
        // 1. Insert a private memory for Project A
        let mem_a = insert_memory_text(
            conn,
            MemoryScopeKind::Project,
            Some(&project_a.project_id),
            "Database connection timeout in Project A",
            "Increase connection pool timeout to 30s when connecting to external postgres",
            &[],
        )?;

        // 2. Insert a global memory
        let mem_global = insert_memory_text(
            conn,
            MemoryScopeKind::UserGlobal,
            None,
            "Always run cargo clippy before commit",
            "Check that cargo clippy --all-targets passes cleanly",
            &[],
        )?;

        // 3. Search as Project B with include_global = true
        // Project A's private memory MUST NOT be visible!
        let results_b_with_global = execute_search(
            conn,
            "connection timeout",
            Some(&project_b.project_id),
            true,
            10,
        )?;
        assert!(
            results_b_with_global
                .iter()
                .all(|r| r.memory_id != mem_a.id),
            "Project A's memory must NEVER be returned to Project B!"
        );

        // 4. Search as Project B with include_global = false
        // Must be completely empty
        let results_b_no_global =
            execute_search(conn, "timeout", Some(&project_b.project_id), false, 10)?;
        assert!(
            results_b_no_global.is_empty(),
            "Project B has no matching memories and global is disabled"
        );

        // 5. Search as Project A with include_global = false
        // Project A's memory MUST be returned!
        let results_a = execute_search(
            conn,
            "connection timeout",
            Some(&project_a.project_id),
            false,
            10,
        )?;
        assert_eq!(results_a.len(), 1);
        assert_eq!(results_a[0].memory_id, mem_a.id);

        // 6. Search global memory as Project B with include_global = true
        let results_global =
            execute_search(conn, "cargo clippy", Some(&project_b.project_id), true, 10)?;
        assert!(!results_global.is_empty());
        assert_eq!(results_global[0].memory_id, mem_global.id);

        // 7. Verify Fallback search isolation (empty query)
        let fallback_b = execute_search(conn, "", Some(&project_b.project_id), false, 10)?;
        assert!(
            fallback_b.is_empty(),
            "Fallback search for Project B without global must return no memories from Project A!"
        );

        let fallback_a = execute_search(conn, "", Some(&project_a.project_id), false, 10)?;
        assert_eq!(fallback_a.len(), 1);
        assert_eq!(fallback_a[0].memory_id, mem_a.id);

        Ok(())
    })
    .await
    .unwrap();
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
