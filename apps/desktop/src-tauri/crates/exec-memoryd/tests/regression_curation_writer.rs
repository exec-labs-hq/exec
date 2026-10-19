//! L5 writer output must become a review candidate or an exact-match outcome.

use exec_memory_protocol::{
    Actor, AgentDecision, ConfidenceLevel, DecisionAction, DraftedLesson, MemoryDraft,
    MemoryScopeKind, RawDraft, Stage, StageResult, Via, WriterError, WriterUnavailable,
};
use exec_memoryd::curation::writer::commit_drafted_lesson;
use exec_memoryd::curation::{checkpoint, curation_report, CurationGates};
use exec_memoryd::db::queries_candidate::get_candidate;
use exec_memoryd::db::queries_events::count_blocked_attempts;
use exec_memoryd::db::queries_memory::insert_memory;
use exec_memoryd::db::queries_memory_state::archive_memory;
use exec_memoryd::db::queries_trajectory::{insert_or_get_trajectory, insert_trajectory_event};
use exec_memoryd::queue::job::enqueue_curation;
use exec_memoryd::queue::lease::{lease_next_job, QueueLane};
use serde_json::json;

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn seeded_job() -> (memory_v2::TestDatabase, String, String, String) {
    let mut conn = memory_v2::migrated_database();
    let proj_writer = memory_v2::project(&conn, "proj_writer").project_id;
    let trajectory = insert_or_get_trajectory(
        &mut conn,
        "user",
        "codex",
        "writer-regression",
        Some(proj_writer.as_str()),
        "workspace",
        1,
        "full_auto",
        "Writer regression",
    )
    .unwrap();
    let event_id = insert_trajectory_event(
        &mut conn,
        &trajectory.id,
        "event-key",
        "event-revision",
        0,
        1,
        "message",
        Some("agent"),
        None,
        Some("The build passed after adding the missing dependency."),
        None,
        "event-hash",
        false,
        true,
    )
    .unwrap();
    let job_id = enqueue_curation(&mut conn, &trajectory.id, 10).unwrap();
    conn.execute(
        "UPDATE sync_queue SET chat_fingerprint = 'chat-fingerprint' WHERE id = ?1",
        [&job_id],
    )
    .unwrap();
    checkpoint::save(
        &conn,
        &job_id,
        "chat-fingerprint",
        "l4",
        &json!({
            "story": { "scope_kind": "project", "scope_id": proj_writer }
        }),
    )
    .unwrap();
    (conn, job_id, trajectory.id, event_id)
}

fn lesson(project_id: &str, evidence_event_ids: Vec<String>) -> DraftedLesson {
    DraftedLesson {
        lesson: Some(RawDraft {
            title: "Add the missing dependency before building".into(),
            lines: vec![
                "Add the dependency before running the build.".into(),
                "The build passed after the missing dependency was added.".into(),
            ],
            labels: vec!["build".into(), "dependency".into()],
            applies_when: Some("when the build reports a missing dependency".into()),
            refs: vec![],
            scope_kind: MemoryScopeKind::Project,
            scope_id: Some(project_id.into()),
        }),
        evidence_event_ids,
        decision: None,
        reason: "The successful build is reusable.".into(),
        writer_harness_id: "codex".into(),
    }
}

/// Commits a lesson whose session had events tagged with `roles`; returns the database.
fn commit_lesson_after(roles: &[&str]) -> memory_v2::TestDatabase {
    let (mut conn, job_id, trajectory_id, event_id) = seeded_job();
    let proj_writer = memory_v2::project(&conn, "proj_writer").project_id;
    for (index, role) in roles.iter().enumerate() {
        let id = insert_trajectory_event(
            &mut conn,
            &trajectory_id,
            &format!("role-key-{index}"),
            &format!("role-revision-{index}"),
            index as u32 + 1,
            1,
            "message",
            Some("agent"),
            None,
            Some("An event."),
            None,
            &format!("role-hash-{index}"),
            false,
            true,
        )
        .unwrap();
        conn.execute(
            "UPDATE trajectory_events SET story_role = ?1, story_role_source = 'jev' WHERE id = ?2",
            rusqlite::params![role, id],
        )
        .unwrap();
    }
    conn.execute(
        "UPDATE sync_queue SET status = 'running', stage = 'l4', lease_owner = 'curation',
         lease_expiry = unixepoch() + 60, report_token = 'writer-report' WHERE id = ?1",
        [&job_id],
    )
    .unwrap();
    curation_report(
        &mut conn,
        &CurationGates::default(),
        &job_id,
        Stage::L4,
        "writer-report",
        StageResult::Write(Ok(lesson(&proj_writer, vec![event_id]))),
    )
    .unwrap();
    conn
}

fn candidate_confidence_after_commit(roles: &[&str]) -> f64 {
    commit_lesson_after(roles)
        .query_row("SELECT confidence FROM memory_candidates", [], |row| {
            row.get(0)
        })
        .unwrap()
}

fn candidate_level_after_commit(roles: &[&str]) -> ConfidenceLevel {
    let conn = commit_lesson_after(roles);
    let id: String = conn
        .query_row("SELECT id FROM memory_candidates", [], |row| row.get(0))
        .unwrap();
    get_candidate(&conn, &id).unwrap().confidence_level
}

#[test]
fn a_smooth_session_makes_a_low_confidence_candidate() {
    assert_eq!(
        candidate_confidence_after_commit(&["routine", "fix", "verification"]),
        0.0
    );
}

#[test]
fn a_user_correction_makes_a_full_confidence_candidate() {
    assert_eq!(
        candidate_confidence_after_commit(&["routine", "user_correction"]),
        1.0
    );
}

#[test]
fn trial_and_error_adds_up_to_full_confidence() {
    assert_eq!(candidate_confidence_after_commit(&["retry"]), 0.5);
    assert_eq!(
        candidate_confidence_after_commit(&["retry", "dead_end"]),
        1.0
    );
}

#[test]
fn the_review_queue_reads_each_session_as_low_medium_or_high() {
    assert_eq!(
        candidate_level_after_commit(&["routine", "fix", "verification"]),
        ConfidenceLevel::Low
    );
    assert_eq!(
        candidate_level_after_commit(&["retry"]),
        ConfidenceLevel::Medium
    );
    assert_eq!(
        candidate_level_after_commit(&["routine", "user_correction"]),
        ConfidenceLevel::High
    );
}

#[test]
fn lesson_candidate_evidence_and_terminal_state_commit_together() {
    let (mut conn, job_id, trajectory_id, event_id) = seeded_job();
    let proj_writer = memory_v2::project(&conn, "proj_writer").project_id;
    let writer_project = proj_writer;
    conn.execute(
        "UPDATE sync_queue SET status = 'running', stage = 'l4', lease_owner = 'curation',
         lease_expiry = unixepoch() + 60, report_token = 'writer-report' WHERE id = ?1",
        [&job_id],
    )
    .unwrap();

    curation_report(
        &mut conn,
        &CurationGates::default(),
        &job_id,
        Stage::L4,
        "writer-report",
        StageResult::Write(Ok(lesson(&writer_project, vec![event_id.clone()]))),
    )
    .unwrap();
    let candidate_id: String = conn
        .query_row("SELECT id FROM memory_candidates", [], |row| row.get(0))
        .unwrap();
    let (origin, source_trajectory_id, relation, writer_harness_id): (
        String,
        String,
        String,
        String,
    ) = conn
        .query_row(
            "SELECT origin, source_trajectory_id, relation, writer_harness_id
             FROM memory_candidates WHERE id = ?1",
            [candidate_id.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(origin, "scan");
    assert_eq!(source_trajectory_id, trajectory_id);
    assert_eq!(relation, "new");
    assert_eq!(writer_harness_id, "codex");
    let evidence_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_evidence WHERE candidate_id = ?1 AND event_id = ?2",
            [candidate_id.as_str(), event_id.as_str()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(evidence_count, 1);
    let (status, stage): (String, String) = conn
        .query_row(
            "SELECT status, stage FROM sync_queue WHERE id = ?1",
            [&job_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!((status.as_str(), stage.as_str()), ("complete", "l5"));
    let judged: (String, Option<i64>) = conn
        .query_row(
            "SELECT judged_fingerprint, judged_at FROM trajectories WHERE id = ?1",
            [&trajectory_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(judged.0, "chat-fingerprint");
    assert!(judged.1.is_some());
}

#[test]
fn lesson_candidate_retains_only_l1_triage_scores() {
    let (mut conn, job_id, _, event_id) = seeded_job();
    let proj_writer = memory_v2::project(&conn, "proj_writer").project_id;
    let writer_project = proj_writer;
    checkpoint::save(
        &conn,
        &job_id,
        "chat-fingerprint",
        "l4",
        &json!({
            "triage": {
                "reusable": 0.91,
                "evidence": 0.83,
                "sensitive": 0.04,
                "scope": "project",
                "domain": "build"
            },
            "answers": { "contains": "unretained payload" },
            "story": { "scope_kind": "project", "scope_id": writer_project, "events": [{ "text": "unretained story text" }] }
        }),
    )
    .unwrap();

    commit_drafted_lesson(
        &mut conn,
        &job_id,
        &lesson(&writer_project, vec![event_id]),
        42,
    )
    .unwrap();

    let scores: Option<String> = conn
        .query_row("SELECT scores_json FROM memory_candidates", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(
        scores,
        Some("{\"evidence\":0.83,\"reusable\":0.91,\"sensitive\":0.04}".into())
    );
}

#[test]
fn skipped_lesson_creates_no_candidate() {
    let (mut conn, job_id, _, event_id) = seeded_job();
    let proj_writer = memory_v2::project(&conn, "proj_writer").project_id;
    let writer_project = proj_writer;
    let mut skipped = lesson(&writer_project, vec![event_id]);
    skipped.decision = Some(AgentDecision {
        action: DecisionAction::Skip,
        target_id: None,
    });

    commit_drafted_lesson(&mut conn, &job_id, &skipped, 42).unwrap();

    let candidates: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_candidates", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(candidates, 0);
}

#[test]
fn invalid_evidence_leaves_no_candidate_or_terminal_state() {
    let (mut conn, job_id, trajectory_id, _) = seeded_job();
    let proj_writer = memory_v2::project(&conn, "proj_writer").project_id;
    let writer_project = proj_writer;

    let error = commit_drafted_lesson(
        &mut conn,
        &job_id,
        &lesson(&writer_project, vec!["other-chat".into()]),
        42,
    )
    .unwrap_err();
    assert!(error.to_string().contains("outside this chat"));
    let candidate_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_candidates", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(candidate_count, 0);
    let status: String = conn
        .query_row(
            "SELECT status FROM sync_queue WHERE id = ?1",
            [&job_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "queued");
    let judged_at: Option<i64> = conn
        .query_row(
            "SELECT judged_at FROM trajectories WHERE id = ?1",
            [&trajectory_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(judged_at, None);
}

#[test]
fn duplicate_active_lesson_confirms_without_a_candidate() {
    let (mut conn, job_id, _, event_id) = seeded_job();
    let proj_writer = memory_v2::project(&conn, "proj_writer").project_id;
    let writer_project = proj_writer;
    let lesson = lesson(&writer_project, vec![event_id]);
    let draft = MemoryDraft::tidy(lesson.lesson.clone().unwrap()).unwrap();
    let memory = insert_memory(&mut conn, &draft, &Actor::user(), Via::Ui, None).unwrap();

    commit_drafted_lesson(&mut conn, &job_id, &lesson, 42).unwrap();

    let candidate_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_candidates", [], |row| {
            row.get(0)
        })
        .unwrap();
    let confirmed_count: i64 = conn
        .query_row(
            "SELECT confirmed_count FROM memory_usage WHERE memory_id = ?1",
            [&memory.id],
            |row| row.get(0),
        )
        .unwrap();
    let confirmation_events: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_audit_events
             WHERE memory_id = ?1 AND action = 'confirmed' AND via = 'scan_review'",
            [&memory.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(candidate_count, 0);
    assert_eq!(confirmed_count, 1);
    assert_eq!(confirmation_events, 1);
}

#[test]
fn archived_duplicate_lesson_blocks_without_a_candidate() {
    let (mut conn, job_id, _, event_id) = seeded_job();
    let proj_writer = memory_v2::project(&conn, "proj_writer").project_id;
    let writer_project = proj_writer;
    let lesson = lesson(&writer_project, vec![event_id]);
    let draft = MemoryDraft::tidy(lesson.lesson.clone().unwrap()).unwrap();
    let memory = insert_memory(&mut conn, &draft, &Actor::user(), Via::Ui, None).unwrap();
    archive_memory(&mut conn, &memory.id, &Actor::user(), Via::Ui).unwrap();

    commit_drafted_lesson(&mut conn, &job_id, &lesson, 42).unwrap();

    let candidate_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_candidates", [], |row| {
            row.get(0)
        })
        .unwrap();
    let status =
        exec_memoryd::db::queries_memory::get_memory(&conn, &memory.id, memory.scope_id.as_deref())
            .unwrap()
            .status;
    assert_eq!(candidate_count, 0);
    assert_eq!(status, exec_memory_protocol::MemoryStatus::Archived);
    assert_eq!(count_blocked_attempts(&conn, &memory.id).unwrap(), 1);
}

fn running_writer_job() -> (memory_v2::TestDatabase, String) {
    let (conn, job_id, _, _) = seeded_job();
    conn.execute(
        "UPDATE sync_queue SET status = 'running', stage = 'l4', lease_owner = 'curation',
         lease_expiry = unixepoch() + 60, report_token = 'writer-report' WHERE id = ?1",
        [&job_id],
    )
    .unwrap();
    (conn, job_id)
}

fn report_writer_error(
    conn: &mut rusqlite::Connection,
    gates: &CurationGates,
    job_id: &str,
    error: WriterError,
) {
    curation_report(
        conn,
        gates,
        job_id,
        Stage::L4,
        "writer-report",
        StageResult::Write(Err(error)),
    )
    .unwrap();
}

#[test]
fn an_unavailable_writer_blocks_the_job_with_its_own_short_reason() {
    for reason in [
        WriterUnavailable::NotInstalled,
        WriterUnavailable::Disabled,
        WriterUnavailable::SignedOut,
        WriterUnavailable::NoCredits,
        WriterUnavailable::TimedOut,
        WriterUnavailable::Unsupported,
    ] {
        let (mut conn, job_id) = running_writer_job();
        let gates = CurationGates::default();

        report_writer_error(&mut conn, &gates, &job_id, WriterError::Unavailable(reason));

        let (status, blocked_reason): (String, String) = conn
            .query_row(
                "SELECT status, blocked_reason FROM sync_queue WHERE id = ?1",
                [&job_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, "blocked");
        assert_eq!(blocked_reason, reason.code());
        // Jobs that wait on the closed gate report the same reason.
        assert_eq!(gates.writer_reason(), reason);
    }
}

#[test]
fn a_bad_answer_is_recorded_as_a_code_and_never_as_the_agents_text() {
    let (mut conn, job_id) = running_writer_job();

    report_writer_error(
        &mut conn,
        &CurationGates::default(),
        &job_id,
        WriterError::BadOutput("writer answer is not valid: secret-token-123".into()),
    );

    let diagnostic: String = conn
        .query_row(
            "SELECT diagnostic_code FROM sync_queue WHERE id = ?1",
            [&job_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(diagnostic, "bad_output");
}

#[test]
fn a_retried_job_does_not_keep_the_reason_it_was_blocked_for() {
    let (mut conn, job_id) = running_writer_job();
    report_writer_error(
        &mut conn,
        &CurationGates::default(),
        &job_id,
        WriterError::Unavailable(WriterUnavailable::SignedOut),
    );
    conn.execute(
        "UPDATE sync_queue SET not_before = 0 WHERE id = ?1",
        [&job_id],
    )
    .unwrap();

    let leased = lease_next_job(&mut conn, "curation", 60, QueueLane::Curation).unwrap();
    assert_eq!(leased.map(|job| job.id), Some(job_id.clone()));

    // The writer is back but answers badly: the row must say so, not "signed out".
    let reason: Option<String> = conn
        .query_row(
            "SELECT blocked_reason FROM sync_queue WHERE id = ?1",
            [&job_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(reason, None);
}

#[test]
fn a_lesson_with_invalid_evidence_counts_as_bad_output_in_curation_report() {
    let (mut conn, job_id) = running_writer_job();
    let proj_writer = memory_v2::project(&conn, "proj_writer").project_id;
    curation_report(
        &mut conn,
        &CurationGates::default(),
        &job_id,
        Stage::L4,
        "writer-report",
        StageResult::Write(Ok(lesson(&proj_writer, vec!["other-chat".into()]))),
    )
    .unwrap();
    let (status, diagnostic): (String, String) = conn
        .query_row(
            "SELECT status, diagnostic_code FROM sync_queue WHERE id = ?1",
            [&job_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        (status.as_str(), diagnostic.as_str()),
        ("queued", "bad_output")
    );
}
