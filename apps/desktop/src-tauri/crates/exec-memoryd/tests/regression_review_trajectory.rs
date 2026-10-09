//! Real ingest, tagging and read paths preserve current event meaning and text.

use exec_memory_protocol::{ConfidenceLevel, DraftedLesson, MemoryScopeKind, RawDraft};
use exec_memoryd::curation::{checkpoint, tagging, writer};
use exec_memoryd::db::queries_candidate::get_candidate;
use exec_memoryd::db::queries_trajectory::{
    get_trajectory_page, list_trajectories, TrajectoryFilter,
};
use exec_memoryd::db::DbHandle;
use exec_memoryd::ingest::{ingest_single_event, IngestEventEnvelope};
use exec_memoryd::operations::run_full_reindex;
use exec_memoryd::queue::job::enqueue_curation;
use serde_json::json;

#[path = "support/memory_v2.rs"]
mod memory_v2;

struct Fixture {
    _root: tempfile::TempDir,
    db: DbHandle,
}

impl Fixture {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let config = memory_v2::daemon_config(root.path());
        let db = DbHandle::open(&config.db_path).unwrap();
        db.with_write(memory_v2::configure_persisted).await.unwrap();
        Self { _root: root, db }
    }

    async fn ingest(&self, sequence: i64, role: &str, text: &str) -> String {
        let role = role.to_string();
        let text = text.to_string();
        self.db
            .with_write(move |conn| {
                ingest_single_event(
                    conn,
                    &IngestEventEnvelope {
                        harness_id: "codex".into(),
                        native_session_id: "review-session".into(),
                        logical_key: format!("event-{sequence}"),
                        event_kind: "message".into(),
                        sequence,
                        occurred_at: 1_727_400_000 + sequence,
                        role: Some(role),
                        tool_name: None,
                        content: Some(text),
                        result_summary: None,
                        metadata: None,
                        workspace_root: None,
                        project_id: None,
                        outcome: None,
                    },
                    None,
                    "review-user",
                )
            })
            .await
            .unwrap()
            .unwrap()
    }

    async fn trajectory_id(&self) -> String {
        self.db
            .with_read(|conn| {
                Ok(
                    list_trajectories(conn, &TrajectoryFilter::default(), 1, None)?.0[0]
                        .id
                        .clone(),
                )
            })
            .await
            .unwrap()
    }

    async fn matches(&self, query: &str) -> usize {
        let query = query.to_string();
        self.db
            .with_read(move |conn| {
                Ok(list_trajectories(
                    conn,
                    &TrajectoryFilter {
                        query: Some(&query),
                        ..Default::default()
                    },
                    10,
                    None,
                )?
                .0
                .len())
            })
            .await
            .unwrap()
    }
}

#[tokio::test]
async fn user_corrections_keep_priority_and_reach_writer_confidence() {
    let fixture = Fixture::new().await;
    fixture.ingest(1, "tool", "The command failed.").await;
    let corrections = [
        "No, that failed. Use pnpm instead.",
        "Actually, retry with pnpm.",
        "Wrong workaround, use pnpm.",
        "No, tests passed for the wrong command.",
    ];
    let mut evidence = Vec::new();
    for (index, text) in corrections.iter().enumerate() {
        evidence.push(fixture.ingest(index as i64 + 2, "user", text).await);
    }
    fixture.ingest(6, "assistant", "Fixed the command.").await;
    fixture.ingest(7, "tool", "Tests passed.").await;
    let trajectory = fixture.trajectory_id().await;
    fixture
        .db
        .with_write(move |conn| {
            for _ in 0..2 {
                assert!(tagging::next_request(conn, &trajectory, "judge")?.is_none());
            }
            let events = tagging::load_events(conn, &trajectory)?;
            for id in &evidence {
                let event = events.iter().find(|event| &event.id == id).unwrap();
                assert_eq!(event.story_role.as_deref(), Some("user_correction"));
            }
            let job = enqueue_curation(conn, &trajectory, 10)?;
            checkpoint::save(
                conn,
                &job,
                "",
                "l4",
                &json!({
                    "story": { "scope_kind": "user_global", "scope_id": null }
                }),
            )?;
            let result = writer::commit_drafted_lesson(
                conn,
                &job,
                &DraftedLesson {
                    lesson: Some(RawDraft {
                        title: "Use pnpm for this workspace".into(),
                        lines: vec!["Use pnpm before running the tests.".into()],
                        labels: vec!["testing".into()],
                        applies_when: None,
                        refs: vec![],
                        scope_kind: MemoryScopeKind::UserGlobal,
                        scope_id: None,
                    }),
                    evidence_event_ids: evidence.clone(),
                    decision: None,
                    reason: "The user corrected the command.".into(),
                    writer_harness_id: "codex".into(),
                },
                42,
            )?;
            let candidate = get_candidate(conn, result["candidate_id"].as_str().unwrap())?;
            assert_eq!(candidate.confidence, 1.0);
            assert_eq!(candidate.confidence_level, ConfidenceLevel::High);
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn search_ignores_replaced_revisions_before_and_after_reindex() {
    let fixture = Fixture::new().await;
    fixture.ingest(1, "tool", "obsoleteword output").await;
    assert_eq!(fixture.matches("obsoleteword").await, 1);
    fixture.ingest(1, "tool", "currentword output").await;
    assert_eq!(fixture.matches("obsoleteword").await, 0);
    assert_eq!(fixture.matches("currentword").await, 1);
    run_full_reindex(&fixture.db).await.unwrap();
    assert_eq!(fixture.matches("obsoleteword").await, 0);
    assert_eq!(fixture.matches("currentword").await, 1);
}

#[tokio::test]
async fn nul_and_unicode_text_survive_bounded_detail_clipping() {
    let fixture = Fixture::new().await;
    let small = "before\0after 🙂";
    let large = format!("\0{}", "🙂".repeat(100_010));
    fixture.ingest(1, "tool", small).await;
    fixture.ingest(2, "tool", &large).await;
    let trajectory = fixture.trajectory_id().await;
    fixture
        .db
        .with_read(move |conn| {
            let page = get_trajectory_page(conn, &trajectory, Some(10), None)?;
            assert_eq!(page.events[0].content_redacted.as_deref(), Some(small));
            assert!(!page.events[0].truncated);
            let clipped = page.events[1].content_redacted.as_deref().unwrap();
            assert_eq!(clipped, large.chars().take(100_000).collect::<String>());
            assert!(page.events[1].truncated);
            assert!(page.next_cursor.is_none());
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn incomplete_stored_utf8_is_reported_instead_of_silently_losing_text() {
    let fixture = Fixture::new().await;
    let event = fixture.ingest(1, "tool", "original valid text").await;
    fixture.db.with_write(move |conn| {
        conn.execute("UPDATE trajectory_events SET content_redacted=CAST(x'616263f0' AS TEXT) WHERE id=?1", [&event])
            .map_err(|error| exec_memory_protocol::MemoryProtocolError::Internal(error.to_string()))?;
        Ok(())
    }).await.unwrap();
    let trajectory = fixture.trajectory_id().await;
    let result = fixture
        .db
        .with_read(move |conn| get_trajectory_page(conn, &trajectory, Some(10), None))
        .await;
    assert!(
        result.is_err(),
        "Malformed stored text must not be silently shortened"
    );
}

#[tokio::test]
async fn nul_and_unicode_clipping_keeps_pages_within_budget_and_all_events_reachable() {
    let fixture = Fixture::new().await;
    let large = format!("\0{}", "🙂".repeat(100_010));
    for sequence in 1..=3 {
        fixture.ingest(sequence, "tool", &large).await;
    }
    let trajectory = fixture.trajectory_id().await;
    fixture
        .db
        .with_read(move |conn| {
            let mut cursor = None;
            let mut seen = Vec::new();
            loop {
                let page = get_trajectory_page(conn, &trajectory, Some(100), cursor.as_deref())?;
                let bytes: usize = page
                    .events
                    .iter()
                    .map(|event| event.content_redacted.as_ref().unwrap().len())
                    .sum();
                assert!(bytes <= 512 * 1024);
                assert_eq!(page.events.len(), 1);
                seen.extend(page.events.iter().map(|event| event.sequence));
                cursor = page.next_cursor;
                if cursor.is_none() {
                    break;
                }
                assert!(seen.len() < 3, "Paging must terminate");
            }
            assert_eq!(seen, [1, 2, 3]);
            Ok(())
        })
        .await
        .unwrap();
}
