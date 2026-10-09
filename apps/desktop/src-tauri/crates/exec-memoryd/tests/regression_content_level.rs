//! Regression test for REV-022: Source content_level enforcement during ingestion.

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::types::ContentLevel;
use exec_memoryd::db::queries_source::{configure_source, upsert_source};
use exec_memoryd::db::queries_trajectory::get_trajectory_events;
use exec_memoryd::db::DbHandle;
use exec_memoryd::queue::reconcile::run_reconcile_source;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tempfile::tempdir;

#[tokio::test]
async fn test_metadata_only_content_level_omits_message_and_tool_content() {
    let dir = tempdir().unwrap();
    let config = memory_v2::daemon_config(dir.path());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());

    let src_id = db
        .with_write(|conn| {
            run_migrations(conn).unwrap();
            let sid = upsert_source(
                conn,
                "codex",
                "local_filesystem",
                "harness_codex",
                true,
                "metadata",
            )?;
            configure_source(conn, &sid, Some(true), Some(ContentLevel::Metadata))?;
            Ok(sid)
        })
        .await
        .unwrap();

    // Create fake home and codex session file
    let fake_home = tempdir().unwrap();
    let fake_home_path = std::fs::canonicalize(fake_home.path()).unwrap();
    let codex_dir = fake_home_path.join(".codex/sessions");
    std::fs::create_dir_all(&codex_dir).unwrap();

    let session_file = codex_dir.join("session_1.jsonl");
    let content = r#"{"id":"ev-1","timestamp":1727400000,"type":"message","role":"user","content":"Super sensitive user prompt"}
{"id":"ev-2","timestamp":1727400005,"type":"tool_use","role":"assistant","content":"Running confidential script","tool":"bash","tool_output":"Secret token: 12345"}
"#;
    std::fs::write(&session_file, content).unwrap();

    let cancelled = Arc::new(AtomicBool::new(false));
    let imported = run_reconcile_source(
        db.clone(),
        &src_id,
        &fake_home_path,
        cancelled,
        |_comp, _tot| {},
    )
    .await
    .expect("reconcile succeeds");

    assert!(imported > 0, "Should have imported events");

    // Fetch the events from the database
    let events = db
        .with_read(|conn| {
            let traj_id: String = conn
                .query_row(
                    "SELECT id FROM trajectories WHERE native_session_id = 'session_1'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            get_trajectory_events(conn, &traj_id, None, None).map(|(events, _)| events)
        })
        .await
        .unwrap();

    assert_eq!(events.len(), 2);
    // Because ContentLevel::Metadata was active, content_redacted MUST be None!
    for ev in events {
        assert!(
            ev.content_redacted.is_none(),
            "Event {} must NOT store visible content when content_level is Metadata, but found: {:?}",
            ev.logical_key,
            ev.content_redacted
        );
    }
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
