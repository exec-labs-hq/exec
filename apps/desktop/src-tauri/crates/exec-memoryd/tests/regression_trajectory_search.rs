//! Session search runs on the server, over every session, one bounded page at a time.

use std::sync::Arc;

use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::{MemoryResult, TrajectoryPage};
use exec_memory_protocol::types::RawIngestEvent;
use exec_memoryd::db::DbHandle;
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::dispatch::dispatch_op;
use tempfile::tempdir;

struct Fixture {
    _root: tempfile::TempDir,
    db: Arc<DbHandle>,
    health: Arc<HealthTracker>,
}

async fn fixture() -> Fixture {
    let root = tempdir().unwrap();
    let config = memory_v2::daemon_config(root.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();
        Ok(())
    })
    .await
    .unwrap();
    Fixture {
        _root: root,
        db,
        health: Arc::new(HealthTracker::new()),
    }
}

impl Fixture {
    async fn ingest(&self, harness: &str, native: &str, project: &str, text: &str, at: i64) {
        let event = RawIngestEvent {
            event_kind: "user_message".into(),
            sequence: 1,
            occurred_at: at,
            role: Some("user".into()),
            tool_name: None,
            visible_content: Some(text.into()),
            result_summary: None,
            metadata_json: None,
            logical_key: format!("{native}-1"),
            outcome: None,
        };
        dispatch_op(
            &self.db,
            &self.health,
            MemoryOp::SubmitBatch {
                harness_id: harness.into(),
                native_session_id: native.into(),
                project_id: Some(project.into()),
                events: vec![event],
            },
        )
        .await
        .unwrap();
    }

    async fn list(
        &self,
        project: Option<&str>,
        query: Option<&str>,
        limit: usize,
        cursor: Option<String>,
    ) -> TrajectoryPage {
        let result = dispatch_op(
            &self.db,
            &self.health,
            MemoryOp::ListTrajectories {
                project_id: project.map(Into::into),
                harness_id: None,
                outcome: None,
                query: query.map(Into::into),
                limit: Some(limit),
                cursor,
            },
        )
        .await
        .unwrap();
        match result {
            MemoryResult::ListTrajectories(page) => page,
            other => panic!("unexpected result: {other:?}"),
        }
    }

    async fn natives(&self, project: &str, query: &str) -> Vec<String> {
        let page = self.list(Some(project), Some(query), 50, None).await;
        let mut natives: Vec<_> = page
            .trajectories
            .into_iter()
            .map(|t| t.native_session_id)
            .collect();
        natives.sort();
        natives
    }
}

async fn seeded() -> Fixture {
    let fixture = fixture().await;
    fixture
        .ingest(
            "codex",
            "alpha-1",
            "proj_a",
            "Fix the authentication timeout",
            1_727_400_001,
        )
        .await;
    fixture
        .ingest(
            "claude_code",
            "beta-2",
            "proj_a",
            "Run the database migration",
            1_727_400_002,
        )
        .await;
    fixture
        .ingest(
            "codex",
            "gamma-3",
            "proj_a",
            "Rename a variable",
            1_727_400_003,
        )
        .await;
    fixture
        .ingest(
            "codex",
            "delta-4",
            "proj_b",
            "Database migration elsewhere",
            1_727_400_004,
        )
        .await;
    fixture
}

#[tokio::test]
async fn text_inside_an_event_finds_its_session() {
    let fixture = seeded().await;
    assert_eq!(fixture.natives("proj_a", "migration").await, ["beta-2"]);
}

/// A row's title is the first thing the person asked, so its own words must find it.
#[tokio::test]
async fn the_words_of_a_displayed_title_find_that_session() {
    let fixture = seeded().await;
    let all = fixture.list(Some("proj_a"), None, 50, None).await;
    for trajectory in &all.trajectories {
        let title = trajectory
            .summary
            .clone()
            .expect("a title from the first request");
        let found = fixture.natives("proj_a", &title).await;
        assert_eq!(
            found,
            std::slice::from_ref(&trajectory.native_session_id),
            "{title:?}"
        );
    }
}

#[tokio::test]
async fn the_last_word_matches_as_a_prefix_and_case_is_ignored() {
    let fixture = seeded().await;
    assert_eq!(fixture.natives("proj_a", "AUTHEN").await, ["alpha-1"]);
    assert_eq!(
        fixture.natives("proj_a", "database migra").await,
        ["beta-2"]
    );
}

#[tokio::test]
async fn session_id_and_agent_match_without_event_text() {
    let fixture = seeded().await;
    assert_eq!(fixture.natives("proj_a", "gamma").await, ["gamma-3"]);
    assert_eq!(fixture.natives("proj_a", "claude").await, ["beta-2"]);
}

#[tokio::test]
async fn a_search_never_leaves_its_project() {
    let fixture = seeded().await;
    assert_eq!(fixture.natives("proj_b", "migration").await, ["delta-4"]);
    assert!(fixture.natives("proj_a", "elsewhere").await.is_empty());
}

#[tokio::test]
async fn no_match_is_an_empty_page_and_blank_text_lists_everything() {
    let fixture = seeded().await;
    assert!(fixture.natives("proj_a", "zzzz").await.is_empty());
    assert_eq!(fixture.natives("proj_a", "   ").await.len(), 3);
}

#[tokio::test]
async fn typed_text_can_never_break_the_query() {
    let fixture = seeded().await;
    for hostile in [
        "\"",
        "AND",
        "OR",
        "NOT x",
        "*",
        "(",
        ")",
        "NEAR(a b)",
        "col:x",
        "-",
        "a\" OR \"b",
        "'; DROP TABLE trajectories;--",
        "%",
        "_",
    ] {
        let page = fixture.list(Some("proj_a"), Some(hostile), 50, None).await;
        assert!(page.trajectories.len() <= 3, "{hostile:?}");
    }
    assert_eq!(fixture.natives("proj_a", "").await.len(), 3);
}

#[tokio::test]
async fn matches_page_in_order_without_gaps_or_repeats() {
    let fixture = fixture().await;
    for n in 0..120 {
        fixture
            .ingest(
                "codex",
                &format!("bulk-{n:03}"),
                "proj_a",
                "common words here",
                1_727_400_000 + n,
            )
            .await;
    }
    fixture
        .ingest("codex", "other", "proj_a", "nothing alike", 1_727_500_000)
        .await;
    let mut seen = Vec::new();
    let mut cursor = None;
    loop {
        let page = fixture
            .list(Some("proj_a"), Some("common"), 50, cursor)
            .await;
        seen.extend(page.trajectories.into_iter().map(|t| t.native_session_id));
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    let mut expected: Vec<_> = (0..120).rev().map(|n| format!("bulk-{n:03}")).collect();
    assert_eq!(seen.len(), 120);
    assert_eq!(seen, std::mem::take(&mut expected));
}

#[tokio::test]
async fn a_huge_limit_is_capped_by_the_server() {
    let fixture = fixture().await;
    for n in 0..130 {
        fixture
            .ingest(
                "codex",
                &format!("many-{n:03}"),
                "proj_a",
                "text",
                1_727_400_000 + n,
            )
            .await;
    }
    let page = fixture.list(Some("proj_a"), None, 1_000_000, None).await;
    assert_eq!(page.trajectories.len(), 100);
    assert!(page.next_cursor.is_some());
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
