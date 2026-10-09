//! Candidate pages must expose every pending suggestion without crossing projects.

use std::sync::Arc;

use exec_memory_protocol::{MemoryOp, MemoryResult};
use exec_memoryd::db::DbHandle;
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::dispatch::dispatch_op;
use rusqlite::params;
use tempfile::tempdir;

#[tokio::test]
async fn candidate_pages_are_stable_across_equal_timestamps_and_project_scoped() {
    let temporary = tempdir().unwrap();
    let config = memory_v2::daemon_config(temporary.path());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();
        for (id, project_id) in [
            ("candidate_a", "proj_a"),
            ("candidate_b", "proj_a"),
            ("candidate_c", "proj_a"),
            ("candidate_other", "proj_b"),
        ] {
            conn.execute(
                "INSERT INTO memory_candidates(
                    id, scope_kind, scope_id, title, body, labels, applies_when, refs_json,
                    status, origin, confidence, content_hash, created_at, relation
                 ) VALUES (?1, 'project', ?2, 'Title', 'Body', '', NULL, '[]', 'pending', 'scan', 1.0, ?1, 100, 'new')",
                params![id, project_id],
            )
            .unwrap();
        }
        Ok(())
    })
    .await
    .unwrap();
    let health = Arc::new(HealthTracker::new());

    let mut cursor = None;
    let mut seen = Vec::new();
    loop {
        let result = dispatch_op(
            &db,
            &health,
            MemoryOp::ListCandidates {
                status: None,
                project_id: Some("proj_a".into()),
                limit: Some(1),
                cursor,
            },
        )
        .await
        .unwrap();
        let MemoryResult::ListCandidates(page) = result else {
            panic!("expected candidate page");
        };
        seen.extend(page.candidates.into_iter().map(|candidate| candidate.id));
        cursor = page.next_cursor;
        if cursor.is_none() || seen.len() > 3 {
            break;
        }
    }
    assert_eq!(seen, ["candidate_c", "candidate_b", "candidate_a"]);
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
