//! Regression tests for automatic trajectory outcomes, project isolation, and reads.

use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::MemoryResult;
use exec_memory_protocol::types::RawIngestEvent;
use exec_memoryd::db::queries_trajectory::{list_trajectories, TrajectoryFilter};
use exec_memoryd::db::DbHandle;
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::dispatch::dispatch_op;
use std::sync::Arc;
use tempfile::tempdir;

#[tokio::test]
async fn test_managed_session_batch_ingest_preserves_project_and_outcome() {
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

    let event = RawIngestEvent {
        event_kind: "user_message".into(),
        sequence: 1,
        occurred_at: 1700000000,
        role: Some("user".into()),
        tool_name: None,
        visible_content: Some("Fix the bug in the authentication module".into()),
        result_summary: None,
        metadata_json: None,
        logical_key: "log_1".into(),
        outcome: Some("success".into()),
    };

    let op = MemoryOp::SubmitBatch {
        harness_id: "claude_code".into(),
        native_session_id: "session_zeta_99".into(),
        project_id: Some("project_zeta".into()),
        events: vec![event],
    };

    let result = dispatch_op(&db, &health, op)
        .await
        .expect("submit batch succeeded");
    match result {
        MemoryResult::SubmitBatch { accepted, .. } => {
            assert_eq!(accepted, 1);
        }
        other => panic!("Unexpected result: {:?}", other),
    }

    // Verify trajectory has project_id and outcome set
    let (matching, _) = db
        .with_read(|conn| {
            list_trajectories(
                conn,
                &TrajectoryFilter {
                    project_id: Some("project_zeta"),
                    outcome: Some("success"),
                    ..Default::default()
                },
                10,
                None,
            )
        })
        .await
        .unwrap();
    assert_eq!(
        matching.len(),
        1,
        "Should find trajectory with project_zeta and success outcome"
    );
    assert_eq!(matching[0].native_session_id, "session_zeta_99");
    assert_eq!(matching[0].project_id.as_deref(), Some("project_zeta"));
    assert_eq!(matching[0].outcome, "success");

    let detail = dispatch_op(
        &db,
        &health,
        MemoryOp::GetTrajectory {
            trajectory_id: matching[0].id.clone(),
            limit: None,
            cursor: None,
        },
    )
    .await
    .unwrap();
    let MemoryResult::GetTrajectory(detail) = detail else {
        panic!("Expected a trajectory detail");
    };
    assert_eq!(detail.trajectory.as_ref().unwrap().id, matching[0].id);
    assert_eq!(detail.trajectory.as_ref().unwrap().outcome, "success");
    assert_eq!(
        detail.trajectory.as_ref().unwrap().ended_at,
        Some(1700000000000)
    );
    assert_eq!(detail.events.len(), 1);

    // Verify project isolation: querying other project returns nothing
    let (other_project, _) = db
        .with_read(|conn| {
            list_trajectories(
                conn,
                &TrajectoryFilter {
                    project_id: Some("project_other"),
                    ..Default::default()
                },
                10,
                None,
            )
        })
        .await
        .unwrap();
    assert!(
        other_project.is_empty(),
        "Project other must not see project_zeta trajectories"
    );
}

#[tokio::test]
async fn test_trajectory_pagination_and_visible_event_count() {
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

    // Ingest session 1 with 2 visible events
    let events1 = vec![
        RawIngestEvent {
            event_kind: "user_message".into(),
            sequence: 1,
            occurred_at: 1727400001,
            role: Some("user".into()),
            tool_name: None,
            visible_content: Some("First prompt".into()),
            result_summary: None,
            metadata_json: None,
            logical_key: "log_1_1".into(),
            outcome: None,
        },
        RawIngestEvent {
            event_kind: "tool_use".into(),
            sequence: 2,
            occurred_at: 1727400002,
            role: Some("assistant".into()),
            tool_name: Some("read_file".into()),
            visible_content: Some("reading file".into()),
            result_summary: None,
            metadata_json: None,
            logical_key: "log_1_2".into(),
            outcome: Some("success".into()),
        },
    ];

    dispatch_op(
        &db,
        &health,
        MemoryOp::SubmitBatch {
            harness_id: "codex".into(),
            native_session_id: "session_pg_1".into(),
            project_id: Some("proj_pg".into()),
            events: events1,
        },
    )
    .await
    .unwrap();

    // Ingest session 2 with 1 visible event
    let events2 = vec![RawIngestEvent {
        event_kind: "user_message".into(),
        sequence: 1,
        occurred_at: 1727400010,
        role: Some("user".into()),
        tool_name: None,
        visible_content: Some("Second session prompt".into()),
        result_summary: None,
        metadata_json: None,
        logical_key: "log_2_1".into(),
        outcome: None,
    }];

    dispatch_op(
        &db,
        &health,
        MemoryOp::SubmitBatch {
            harness_id: "codex".into(),
            native_session_id: "session_pg_2".into(),
            project_id: Some("proj_pg".into()),
            events: events2,
        },
    )
    .await
    .unwrap();

    // Page 1: limit 1
    let (page1, cursor1) = db
        .with_read(|conn| {
            list_trajectories(
                conn,
                &TrajectoryFilter {
                    project_id: Some("proj_pg"),
                    ..Default::default()
                },
                1,
                None,
            )
        })
        .await
        .unwrap();

    assert_eq!(page1.len(), 1);
    assert!(
        cursor1.is_some(),
        "Cursor should be present for limit 1 of 2 records"
    );
    // Trajectories ordered by started_at DESC, so session 2 (started_at 1727400010) comes first
    assert_eq!(page1[0].native_session_id, "session_pg_2");
    assert_eq!(
        page1[0].visible_event_count, 1,
        "Session 2 should have 1 visible event"
    );
    // Verify timestamp was normalized to milliseconds (1727400010 * 1000)
    assert_eq!(page1[0].started_at, 1727400010000);

    // Page 2: using cursor from page 1
    let cur = cursor1.clone();
    let (page2, cursor2) = db
        .with_read(move |conn| {
            list_trajectories(
                conn,
                &TrajectoryFilter {
                    project_id: Some("proj_pg"),
                    ..Default::default()
                },
                1,
                cur.as_deref(),
            )
        })
        .await
        .unwrap();

    assert_eq!(page2.len(), 1);
    assert_eq!(page2[0].native_session_id, "session_pg_1");
    assert_eq!(
        page2[0].visible_event_count, 2,
        "Session 1 should have 2 visible events"
    );
    assert_eq!(page2[0].started_at, 1727400001000);
    assert!(cursor2.is_none(), "No more pages after last record");
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
