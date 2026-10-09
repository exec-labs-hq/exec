//! Regression coverage for retained trajectory payloads.

use std::sync::Arc;

use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::MemoryResult;
use exec_memory_protocol::types::RawIngestEvent;
use exec_memoryd::db::DbHandle;
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::dispatch::dispatch_op;
use tempfile::tempdir;

#[tokio::test]
async fn tool_result_summary_is_retained_in_trajectory_detail() {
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

    dispatch_op(
        &db,
        &health,
        MemoryOp::SubmitBatch {
            harness_id: "codex".into(),
            native_session_id: "tool-output-session".into(),
            project_id: Some("proj_test".into()),
            events: vec![RawIngestEvent {
                event_kind: "tool_result".into(),
                sequence: 1,
                occurred_at: 1_727_400_000,
                role: Some("tool".into()),
                tool_name: Some("read_file".into()),
                visible_content: None,
                result_summary: Some("file contents retained safely".into()),
                metadata_json: None,
                logical_key: "tool-result-1".into(),
                outcome: Some("ok".into()),
            }],
        },
    )
    .await
    .unwrap();

    let result = dispatch_op(
        &db,
        &health,
        MemoryOp::ListTrajectories {
            project_id: Some("proj_test".into()),
            harness_id: None,
            outcome: None,
            query: None,
            limit: Some(1),
            cursor: None,
        },
    )
    .await
    .unwrap();
    let trajectory_id = match result {
        MemoryResult::ListTrajectories(page) => page.trajectories[0].id.clone(),
        other => panic!("unexpected result: {other:?}"),
    };

    let detail = dispatch_op(
        &db,
        &health,
        MemoryOp::GetTrajectory {
            trajectory_id,
            limit: None,
            cursor: None,
        },
    )
    .await
    .unwrap();
    let events = match detail {
        MemoryResult::GetTrajectory(detail) => detail.events,
        other => panic!("unexpected result: {other:?}"),
    };

    assert_eq!(events.len(), 1);
    assert_eq!(events[0].tool_name.as_deref(), Some("read_file"));
    assert_eq!(
        events[0].content_redacted.as_deref(),
        Some("file contents retained safely")
    );
}

#[tokio::test]
async fn replayed_tool_result_replaces_the_empty_active_revision() {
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

    let submit = |result_summary: Option<&str>| MemoryOp::SubmitBatch {
        harness_id: "codex".into(),
        native_session_id: "replay-session".into(),
        project_id: Some("proj_replay".into()),
        events: vec![RawIngestEvent {
            event_kind: "tool_result".into(),
            sequence: 1,
            occurred_at: 1_727_400_000,
            role: Some("tool".into()),
            tool_name: Some("shell".into()),
            visible_content: None,
            result_summary: result_summary.map(str::to_string),
            metadata_json: None,
            logical_key: "same-logical-event".into(),
            outcome: Some("ok".into()),
        }],
    };

    dispatch_op(&db, &health, submit(None)).await.unwrap();
    dispatch_op(&db, &health, submit(Some("replayed output")))
        .await
        .unwrap();

    let listed = dispatch_op(
        &db,
        &health,
        MemoryOp::ListTrajectories {
            project_id: Some("proj_replay".into()),
            harness_id: None,
            outcome: None,
            query: None,
            limit: Some(1),
            cursor: None,
        },
    )
    .await
    .unwrap();
    let trajectory_id = match listed {
        MemoryResult::ListTrajectories(page) => page.trajectories[0].id.clone(),
        other => panic!("unexpected result: {other:?}"),
    };
    let detail = dispatch_op(
        &db,
        &health,
        MemoryOp::GetTrajectory {
            trajectory_id,
            limit: None,
            cursor: None,
        },
    )
    .await
    .unwrap();

    let events = match detail {
        MemoryResult::GetTrajectory(detail) => detail.events,
        other => panic!("unexpected result: {other:?}"),
    };
    assert_eq!(events.len(), 1);
    assert_eq!(
        events[0].content_redacted.as_deref(),
        Some("replayed output")
    );
}

#[tokio::test]
async fn replayed_event_replaces_same_content_when_its_activity_type_changes() {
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

    let event = |event_kind: &str, role: Option<&str>, tool_name: Option<&str>| RawIngestEvent {
        event_kind: event_kind.into(),
        sequence: 1,
        occurred_at: 1_727_400_000,
        role: role.map(str::to_string),
        tool_name: tool_name.map(str::to_string),
        visible_content: Some("same retained output".into()),
        result_summary: None,
        metadata_json: None,
        logical_key: "reclassified-event".into(),
        outcome: Some("ok".into()),
    };
    for next in [
        event("GENERIC", None, None),
        event("tool_result", Some("tool"), Some("read_file")),
    ] {
        dispatch_op(
            &db,
            &health,
            MemoryOp::SubmitBatch {
                harness_id: "antigravity".into(),
                native_session_id: "reclassified-session".into(),
                project_id: Some("proj_replay".into()),
                events: vec![next],
            },
        )
        .await
        .unwrap();
    }

    let listed = dispatch_op(
        &db,
        &health,
        MemoryOp::ListTrajectories {
            project_id: Some("proj_replay".into()),
            harness_id: None,
            outcome: None,
            query: None,
            limit: Some(1),
            cursor: None,
        },
    )
    .await
    .unwrap();
    let trajectory_id = match listed {
        MemoryResult::ListTrajectories(page) => page.trajectories[0].id.clone(),
        other => panic!("unexpected result: {other:?}"),
    };
    let detail = dispatch_op(
        &db,
        &health,
        MemoryOp::GetTrajectory {
            trajectory_id,
            limit: None,
            cursor: None,
        },
    )
    .await
    .unwrap();
    let events = match detail {
        MemoryResult::GetTrajectory(detail) => detail.events,
        other => panic!("unexpected result: {other:?}"),
    };
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event_kind, "tool_result");
    assert_eq!(events[0].tool_name.as_deref(), Some("read_file"));
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
