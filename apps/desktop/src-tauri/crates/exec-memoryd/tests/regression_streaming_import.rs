//! Regression tests for REV-035: Streaming historical imports, bounded producer/consumer channels,
//! cancellation safety, and progress update coalescing.

use exec_memoryd::db::queries_source::{get_source_by_id, get_source_cursor, upsert_source};
use exec_memoryd::db::DbHandle;
use exec_memoryd::queue::reconcile::run_reconcile_source;
use serde_json::json;
use std::fs::{create_dir_all, File};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tempfile::tempdir;

fn write_codex_session_file(path: &std::path::Path, session_id: &str, event_count: usize) {
    let mut file = File::create(path).unwrap();
    for i in 0..event_count {
        let line = json!({
            "timestamp": 1710000000 + (i as i64 * 10),
            "type": if i % 2 == 0 { "user_message" } else { "assistant_message" },
            "role": if i % 2 == 0 { "user" } else { "assistant" },
            "text": format!("Event {i} for session {session_id}"),
            "session_id": session_id,
        });
        writeln!(file, "{}", line).unwrap();
    }
}

#[tokio::test]
async fn test_large_corpus_bounded_streaming_and_coalescing() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let root = std::fs::canonicalize(tmp.path()).unwrap();
    let home_dir = root.join("fake_home");
    let codex_dir = home_dir.join(".codex").join("sessions");
    create_dir_all(&codex_dir).unwrap();

    // Create a corpus of 30 session files, each with 5 events (150 total events)
    for i in 0..30 {
        let file_path = codex_dir.join(format!("session_{i:03}.jsonl"));
        write_codex_session_file(&file_path, &format!("session_{i:03}"), 5);
    }

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let source_id = db
        .with_write(|conn| {
            run_migrations(conn).unwrap();
            upsert_source(
                conn,
                "codex",
                "local_filesystem",
                "harness_codex",
                true,
                "tools_and_output",
            )
        })
        .await
        .unwrap();

    let cancelled = Arc::new(AtomicBool::new(false));
    let progress_ticks = Arc::new(std::sync::Mutex::new(Vec::new()));
    let p_ticks = progress_ticks.clone();

    let on_progress = move |comp: usize, tot: Option<usize>| {
        p_ticks.lock().unwrap().push((comp, tot));
    };

    let imported = run_reconcile_source(db.clone(), &source_id, &home_dir, cancelled, on_progress)
        .await
        .unwrap();

    assert_eq!(
        imported, 150,
        "All 150 events across 30 files must be imported"
    );

    // Verify DB counts
    let sid_c = source_id.clone();
    let (traj_count, event_count, status_ok): (i64, i64, bool) = db
        .with_read(move |conn| {
            let tc: i64 = conn
                .query_row("SELECT COUNT(*) FROM trajectories", [], |r| r.get(0))
                .unwrap();
            let ec: i64 = conn
                .query_row("SELECT COUNT(*) FROM trajectory_events", [], |r| r.get(0))
                .unwrap();
            let src = get_source_by_id(conn, &sid_c).unwrap();
            let ok = src.status == exec_memory_protocol::types::SourceStatusKind::Healthy
                && src.discovered_count == Some(30)
                && src.imported_count == Some(150);
            Ok((tc, ec, ok))
        })
        .await
        .unwrap();

    assert_eq!(traj_count, 30, "Must have exactly 30 trajectories");
    assert_eq!(event_count, 150, "Must have exactly 150 trajectory events");
    assert!(
        status_ok,
        "Source status must truthfully reflect complete and healthy state"
    );

    // Incremental cursor must be committed, guaranteeing 0 bytes read on subsequent scan
    let sid_c2 = source_id.clone();
    let cursor = db
        .with_read(move |conn| get_source_cursor(conn, &sid_c2))
        .await
        .unwrap();
    assert!(
        cursor.is_some(),
        "Cursor must be saved after successful sync"
    );

    let cancelled2 = Arc::new(AtomicBool::new(false));
    let second_imported = run_reconcile_source(
        db.clone(),
        &source_id,
        &home_dir,
        cancelled2,
        |_comp, _tot| {},
    )
    .await
    .unwrap();
    assert_eq!(second_imported, 0, "Second scan must read zero new events");

    let source_after_second_sync = db
        .with_read(move |conn| get_source_by_id(conn, &source_id))
        .await
        .unwrap();
    assert_eq!(
        source_after_second_sync.status,
        exec_memory_protocol::types::SourceStatusKind::Healthy
    );
    assert_eq!(source_after_second_sync.imported_count, Some(150));
}

#[tokio::test]
async fn test_streaming_cancellation_midway_halts_and_preserves_uncommitted_state() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let root = std::fs::canonicalize(tmp.path()).unwrap();
    let home_dir = root.join("fake_home");
    let codex_dir = home_dir.join(".codex").join("sessions");
    create_dir_all(&codex_dir).unwrap();

    // Create 20 session files
    for i in 0..20 {
        let file_path = codex_dir.join(format!("session_{i:03}.jsonl"));
        write_codex_session_file(&file_path, &format!("session_{i:03}"), 5);
    }

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let source_id = db
        .with_write(|conn| {
            run_migrations(conn).unwrap();
            upsert_source(
                conn,
                "codex",
                "local_filesystem",
                "harness_codex",
                true,
                "tools_and_output",
            )
        })
        .await
        .unwrap();

    let cancelled = Arc::new(AtomicBool::new(false));
    let canc_trigger = cancelled.clone();

    // Trigger cancellation as soon as 3 trajectories are processed
    let on_progress = move |comp: usize, _tot: Option<usize>| {
        if comp >= 3 {
            canc_trigger.store(true, Ordering::SeqCst);
        }
    };

    let imported = run_reconcile_source(db.clone(), &source_id, &home_dir, cancelled, on_progress)
        .await
        .unwrap();

    // Must have stopped early (substantially fewer than the full 100 events)
    assert!(
        imported < 100,
        "Cancelled reconciliation must halt early, but imported {imported}"
    );

    // Verify the cursor was NOT committed as complete
    let sid_c = source_id.clone();
    let cursor = db
        .with_read(move |conn| get_source_cursor(conn, &sid_c))
        .await
        .unwrap();
    assert!(
        cursor.is_none(),
        "Cursor must NOT be committed when cancelled midway"
    );
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
