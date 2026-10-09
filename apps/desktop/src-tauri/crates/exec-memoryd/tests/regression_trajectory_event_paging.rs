//! A session detail must never load a whole transcript in one response.

use std::sync::Arc;

use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::{MemoryResult, TrajectoryDetail};
use exec_memory_protocol::types::RawIngestEvent;
use exec_memoryd::db::DbHandle;
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::dispatch::dispatch_op;
use tempfile::tempdir;

const EVENTS: u32 = 200;

struct Fixture {
    _root: tempfile::TempDir,
    db: Arc<DbHandle>,
    health: Arc<HealthTracker>,
    trajectory_id: String,
}

async fn fixture() -> Fixture {
    fixture_with(EVENTS, |sequence| format!("message {sequence}")).await
}

async fn fixture_with(count: u32, content: impl Fn(u32) -> String) -> Fixture {
    let root = tempdir().unwrap();
    let config = memory_v2::daemon_config(root.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let health = Arc::new(HealthTracker::new());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();
        Ok(())
    })
    .await
    .unwrap();
    let events = (1..=count)
        .map(|sequence| RawIngestEvent {
            event_kind: "user_message".into(),
            sequence,
            occurred_at: 1_727_400_000 + i64::from(sequence),
            role: Some("user".into()),
            tool_name: None,
            visible_content: Some(content(sequence)),
            result_summary: None,
            metadata_json: None,
            logical_key: format!("event-{sequence}"),
            outcome: None,
        })
        .collect();
    dispatch_op(
        &db,
        &health,
        MemoryOp::SubmitBatch {
            harness_id: "codex".into(),
            native_session_id: "long-session".into(),
            project_id: Some("proj_paging".into()),
            events,
        },
    )
    .await
    .unwrap();
    let listed = dispatch_op(
        &db,
        &health,
        MemoryOp::ListTrajectories {
            project_id: Some("proj_paging".into()),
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
    Fixture {
        _root: root,
        db,
        health,
        trajectory_id,
    }
}

impl Fixture {
    async fn detail(&self, op: MemoryOp) -> Result<TrajectoryDetail, String> {
        match dispatch_op(&self.db, &self.health, op).await {
            Ok(MemoryResult::GetTrajectory(detail)) => Ok(detail),
            Ok(other) => panic!("unexpected result: {other:?}"),
            Err(error) => Err(error.to_string()),
        }
    }
}

fn get(trajectory_id: &str, limit: Option<usize>, cursor: Option<String>) -> MemoryOp {
    MemoryOp::GetTrajectory {
        trajectory_id: trajectory_id.into(),
        limit,
        cursor,
    }
}

#[tokio::test]
async fn an_unbounded_request_returns_one_default_page() {
    let fixture = fixture().await;
    let detail = fixture
        .detail(get(&fixture.trajectory_id, None, None))
        .await
        .unwrap();
    assert_eq!(detail.events.len(), 20);
    assert!(detail.next_cursor.is_some());
}

#[tokio::test]
async fn a_huge_limit_is_capped_by_the_server() {
    let fixture = fixture().await;
    let detail = fixture
        .detail(get(&fixture.trajectory_id, Some(1_000_000), None))
        .await
        .unwrap();
    assert_eq!(detail.events.len(), 100);
}

#[tokio::test]
async fn pages_cover_every_event_once_in_order_and_then_stop() {
    let fixture = fixture().await;
    let mut sequences = Vec::new();
    let mut cursor = None;
    let mut pages = 0;
    loop {
        let detail = fixture
            .detail(get(&fixture.trajectory_id, Some(100), cursor))
            .await
            .unwrap();
        sequences.extend(detail.events.iter().map(|event| event.sequence));
        pages += 1;
        cursor = detail.next_cursor;
        if cursor.is_none() {
            break;
        }
        assert!(pages < 10, "paging did not terminate");
    }
    assert_eq!(pages, 2);
    assert_eq!(sequences, (1..=EVENTS).collect::<Vec<_>>());
}

#[tokio::test]
async fn a_page_ending_exactly_at_the_last_event_has_no_cursor() {
    let fixture = fixture().await;
    let first = fixture
        .detail(get(&fixture.trajectory_id, Some(100), None))
        .await
        .unwrap();
    assert_eq!(first.events.len(), 100);
    let second = fixture
        .detail(get(&fixture.trajectory_id, Some(100), first.next_cursor))
        .await
        .unwrap();
    assert_eq!(second.events.len(), 100);
    assert_eq!(second.events[99].sequence, EVENTS);
    assert!(second.next_cursor.is_none());
}

#[tokio::test]
async fn a_malformed_cursor_is_refused_not_restarted() {
    let fixture = fixture().await;
    for cursor in ["", "abc", "x:1", "12"] {
        assert!(
            fixture
                .detail(get(&fixture.trajectory_id, None, Some(cursor.into())))
                .await
                .is_err(),
            "cursor {cursor:?} was accepted"
        );
    }
}

/// Ingest keeps up to 1 MiB per event, but one response frame is 4 MiB.
#[tokio::test]
async fn a_page_of_large_events_stays_far_below_the_frame_limit() {
    let fixture = fixture_with(10, |sequence| format!("{sequence}:{}", "x".repeat(400_000))).await;
    let detail = fixture
        .detail(get(&fixture.trajectory_id, Some(100), None))
        .await
        .unwrap();
    let bytes: usize = detail
        .events
        .iter()
        .map(|event| event.content_redacted.as_deref().map_or(0, str::len))
        .sum();
    assert!(
        bytes <= 512 * 1024,
        "one page carried {bytes} bytes of event content"
    );
}

#[tokio::test]
async fn only_the_first_page_carries_the_session_record() {
    let fixture = fixture().await;
    let first = fixture
        .detail(get(&fixture.trajectory_id, Some(100), None))
        .await
        .unwrap();
    assert_eq!(first.trajectory.unwrap().id, fixture.trajectory_id);
    let second = fixture
        .detail(get(&fixture.trajectory_id, Some(100), first.next_cursor))
        .await
        .unwrap();
    assert!(second.trajectory.is_none());
    assert_eq!(second.events.len(), 100);
}

#[tokio::test]
async fn a_later_page_of_a_missing_session_is_not_found() {
    let fixture = fixture().await;
    let error = fixture
        .detail(get("missing", None, Some("1:e1".into())))
        .await
        .unwrap_err();
    assert!(error.contains("not found"), "{error}");
}

#[tokio::test]
async fn large_events_are_clipped_and_every_event_is_still_reachable() {
    let fixture = fixture_with(10, |sequence| format!("{sequence}:{}", "x".repeat(400_000))).await;
    let mut sequences = Vec::new();
    let mut cursor = None;
    loop {
        let detail = fixture
            .detail(get(&fixture.trajectory_id, Some(100), cursor))
            .await
            .unwrap();
        let bytes: usize = detail
            .events
            .iter()
            .map(|event| event.content_redacted.as_deref().map_or(0, str::len))
            .sum();
        assert!(bytes <= 512 * 1024, "a page carried {bytes} bytes");
        for event in &detail.events {
            let text = event.content_redacted.as_deref().unwrap();
            assert_eq!(text.chars().count(), 100_000);
            assert!(event.truncated, "a clipped event must say so");
            sequences.push(event.sequence);
        }
        cursor = detail.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(sequences, (1..=10).collect::<Vec<_>>());
}

#[tokio::test]
async fn small_events_are_returned_whole_and_unflagged() {
    let fixture = fixture().await;
    let detail = fixture
        .detail(get(&fixture.trajectory_id, Some(1), None))
        .await
        .unwrap();
    assert_eq!(
        detail.events[0].content_redacted.as_deref(),
        Some("message 1")
    );
    assert!(!detail.events[0].truncated);
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
