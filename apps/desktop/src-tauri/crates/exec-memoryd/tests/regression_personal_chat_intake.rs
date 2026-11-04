//! A personal chat batch (no project) is stored as one personal trajectory and
//! stays invisible to every project lane.

use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::MemoryResult;
use exec_memory_protocol::types::RawIngestEvent;
use exec_memoryd::db::queries_trajectory::{list_trajectories, TrajectoryFilter};
use exec_memoryd::db::DbHandle;
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::dispatch::dispatch_op;
use std::sync::Arc;
use tempfile::tempdir;

#[path = "support/memory_v2.rs"]
mod memory_v2;
use memory_v2::configure_persisted as run_migrations;

fn event(key: &str, sequence: u32, kind: &str, role: &str, text: &str) -> RawIngestEvent {
    RawIngestEvent {
        logical_key: key.into(),
        sequence,
        occurred_at: 1_700_000_000,
        event_kind: kind.into(),
        role: Some(role.into()),
        tool_name: None,
        visible_content: Some(text.into()),
        result_summary: None,
        outcome: Some("success".into()),
        metadata_json: None,
    }
}

fn batch() -> MemoryOp {
    MemoryOp::SubmitBatch {
        harness_id: "codex".into(),
        native_session_id: "personal-chat-1".into(),
        project_id: None,
        events: vec![
            event(
                "personal:user:u1",
                1,
                "user_prompt",
                "user",
                "I prefer short answers",
            ),
            event("personal:assistant:a1", 2, "message", "assistant", "Noted."),
        ],
    }
}

#[tokio::test]
async fn a_projectless_personal_batch_is_one_trajectory_and_replays_exactly_once() {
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

    let first = dispatch_op(&db, &health, batch()).await.unwrap();
    assert!(matches!(
        first,
        MemoryResult::SubmitBatch {
            accepted: 2,
            deduplicated: 0
        }
    ));
    // The outbox replays after a missed acknowledgement; ingest must absorb it.
    let replay = dispatch_op(&db, &health, batch()).await.unwrap();
    assert!(matches!(
        replay,
        MemoryResult::SubmitBatch {
            accepted: 0,
            deduplicated: 2
        }
    ));

    let (personal, project) = db
        .with_read(|conn| {
            let personal = list_trajectories(conn, &TrajectoryFilter::default(), 10, None)?.0;
            let project = list_trajectories(
                conn,
                &TrajectoryFilter {
                    project_id: Some("any-project"),
                    ..Default::default()
                },
                10,
                None,
            )?
            .0;
            Ok((personal, project))
        })
        .await
        .unwrap();
    assert_eq!(personal.len(), 1);
    assert_eq!(personal[0].native_session_id, "personal-chat-1");
    assert_eq!(personal[0].project_id, None);
    assert!(
        project.is_empty(),
        "a personal chat belongs to no project lane"
    );
}
