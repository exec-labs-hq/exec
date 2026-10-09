//! Processing status must be readable for source work against the migrated schema.

use exec_memory_protocol::{ProcessingKind, ProcessingState};
use exec_memoryd::db::queries_processing::get_processing_status;
use exec_memoryd::db::queries_source::upsert_source;
use exec_memoryd::db::run_migrations;
use rusqlite::{params, Connection};

#[test]
fn processing_status_reads_source_work_without_a_display_name_column() {
    let mut conn = Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    let source_id = upsert_source(
        &mut conn,
        "claude_code",
        "local_file",
        "source-fingerprint",
        true,
        "tools_and_output",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO sync_queue (id, work_kind, source_id, reason, status, created_at, updated_at)
         VALUES ('work-1', 'reconcile_source', ?1, 'source_refresh', 'queued', 100, 100)",
        params![source_id],
    )
    .unwrap();

    let status = get_processing_status(&conn, None).unwrap();
    assert_eq!(status.counts.queued, 1);
    assert_eq!(status.items.len(), 1);
    assert_eq!(status.items[0].kind, ProcessingKind::Source);
    assert_eq!(status.items[0].state, ProcessingState::Queued);
    assert_eq!(status.items[0].title, "Claude Code");
    assert_eq!(status.items[0].harness_id.as_deref(), Some("claude_code"));
}

#[test]
fn processing_counts_include_work_beyond_the_display_limit() {
    let mut conn = Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    for index in 0..106 {
        let status = if index < 101 {
            "queued"
        } else if index < 103 {
            "running"
        } else {
            "blocked"
        };
        conn.execute(
            "INSERT INTO sync_queue (id, work_kind, reason, status, created_at, updated_at)
             VALUES (?1, 'reindex', 'test', ?2, ?3, ?3)",
            params![format!("work-{index}"), status, index],
        )
        .unwrap();
    }

    let status = get_processing_status(&conn, None).unwrap();
    assert_eq!(status.items.len(), 100, "the display list remains capped");
    assert_eq!(status.counts.queued, 101);
    assert_eq!(status.counts.running, 2);
    assert_eq!(status.counts.blocked, 3);
}

#[test]
fn failed_jobs_are_visible_with_their_diagnostic_and_project_filter_excludes_global_work() {
    let mut conn = Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    for (id, project) in [("chat-a", "proj_A"), ("chat-b", "proj_B")] {
        conn.execute(
            "INSERT INTO trajectories (id, os_user_namespace, harness_id, native_session_id, project_id,
              workspace_path_hash, started_at, outcome, coverage, title)
             VALUES (?1, 'user', 'codex', ?1, ?2, 'hash', 1, 'unknown', 'full', ?1)",
            params![id, project],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sync_queue (id, work_kind, subject_id, reason, status, diagnostic_code, created_at, updated_at)
             VALUES (?1, 'curate_trajectory', ?2, 'test', 'failed', 'idempotency_outcome_unknown', 1, 1)",
            params![format!("job-{id}"), id],
        )
        .unwrap();
    }
    conn.execute(
        "INSERT INTO sync_queue (id, work_kind, reason, status, created_at, updated_at)
         VALUES ('global-index', 'reindex', 'test', 'queued', 1, 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO sync_queue (id, work_kind, subject_id, reason, status, created_at, updated_at)
         VALUES ('global-failed-index', 'reindex', 'chat-a', 'test', 'failed', 1, 1)",
        [],
    )
    .unwrap();

    let all = get_processing_status(&conn, None).unwrap();
    assert_eq!(all.counts.failed, 3);
    assert_eq!(all.counts.queued, 1);
    assert_eq!(all.items.len(), 4);

    let project = get_processing_status(&conn, Some("proj_A")).unwrap();
    assert_eq!(project.counts.failed, 1);
    assert_eq!(
        project.counts.queued, 0,
        "global work belongs in All projects"
    );
    assert_eq!(project.items.len(), 1);
    assert_eq!(project.items[0].id, "job-chat-a");
    assert_eq!(project.items[0].state, ProcessingState::Failed);
    assert_eq!(
        project.items[0].blocked_reason.as_deref(),
        Some("idempotency_outcome_unknown")
    );
}

#[test]
fn recent_results_include_legacy_writer_jobs_and_summarize_terminal_outcomes() {
    let mut conn = Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    let results = [
        (
            "suggested",
            "completed",
            serde_json::json!({"lesson": {"lesson": {"title": "Keep tests deterministic"}}, "candidate_id": "cand-1", "outcome": null}),
        ),
        (
            "known",
            "complete",
            serde_json::json!({"lesson": {"lesson": {"title": "Known"}}, "candidate_id": null, "outcome": {"outcome": "confirmed", "memory_id": "mem-1"}}),
        ),
        (
            "archived",
            "completed",
            serde_json::json!({"lesson": {"lesson": {"title": "Archived"}}, "candidate_id": null, "outcome": {"outcome": "blocked_archived", "memory_id": "mem-2", "archived_at": 1}}),
        ),
        (
            "skipped",
            "complete",
            serde_json::json!({"lesson": {"lesson": null, "decision": {"action": "skip"}}, "candidate_id": null, "outcome": null}),
        ),
    ];
    for (index, (id, status, result)) in results.iter().enumerate() {
        conn.execute(
            "INSERT INTO sync_queue (id, work_kind, reason, status, result_json, created_at, updated_at)
             VALUES (?1, 'curate_trajectory', 'test', ?2, ?3, ?4, ?4)",
            params![id, status, result.to_string(), index as i64],
        )
        .unwrap();
    }

    let status = get_processing_status(&conn, None).unwrap();
    assert_eq!(
        status.recent.len(),
        4,
        "legacy completed jobs remain visible"
    );
    let find = |id| status.recent.iter().find(|result| result.id == id).unwrap();
    assert_eq!(find("suggested").suggested, 1);
    assert!(find("known").already_known);
    assert!(find("archived").blocked_by_archive);
    assert!(find("skipped").nothing_reusable);
}
