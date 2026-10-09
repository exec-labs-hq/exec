//! L5 candidate identity and exact-match precedence regressions.

use exec_memory_protocol::{
    Actor, AgentDecision, DecisionAction, DraftedLesson, MemoryDraft, MemoryScopeKind, RawDraft,
    Via,
};
use exec_memoryd::curation::writer::commit_drafted_lesson;
use exec_memoryd::db::queries_events::count_blocked_attempts;
use exec_memoryd::db::queries_memory::insert_memory;
use exec_memoryd::db::queries_memory_state::archive_memory;
use exec_memoryd::db::queries_trajectory::{insert_or_get_trajectory, insert_trajectory_event};
use exec_memoryd::queue::job::enqueue_curation;
use rusqlite::Connection;

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn queued_job(conn: &mut Connection, session: &str, project_id: &str) -> (String, String) {
    let trajectory = insert_or_get_trajectory(
        conn,
        "user",
        "codex",
        session,
        Some(project_id),
        "workspace",
        1,
        "full_auto",
        "Candidate identity regression",
    )
    .unwrap();
    let event_id = insert_trajectory_event(
        conn,
        &trajectory.id,
        &format!("{session}-event"),
        &format!("{session}-revision"),
        0,
        1,
        "message",
        Some("agent"),
        None,
        Some("The build passed after adding the missing dependency."),
        None,
        &format!("{session}-hash"),
        false,
        true,
    )
    .unwrap();
    let job_id = enqueue_curation(conn, &trajectory.id, 10).unwrap();
    conn.execute(
        "UPDATE sync_queue SET chat_fingerprint = ?1 WHERE id = ?2",
        [format!("{session}-fingerprint"), job_id.clone()],
    )
    .unwrap();
    exec_memoryd::curation::checkpoint::save(
        conn,
        &job_id,
        &format!("{session}-fingerprint"),
        "l4",
        &serde_json::json!({
            "story": { "scope_kind": "project", "scope_id": project_id }
        }),
    )
    .unwrap();
    (job_id, event_id)
}

fn lesson(project_id: &str, event_id: String) -> DraftedLesson {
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
        evidence_event_ids: vec![event_id],
        decision: None,
        reason: "The successful build is reusable.".into(),
        writer_harness_id: "codex".into(),
    }
}

fn candidate_id(result: &serde_json::Value) -> String {
    result["candidate_id"].as_str().unwrap().into()
}

#[test]
fn identical_lessons_in_different_projects_keep_separate_candidates() {
    let mut conn = memory_v2::migrated_database();
    let proj_a = memory_v2::project(&conn, "proj_a").project_id;
    let proj_b = memory_v2::project(&conn, "proj_b").project_id;
    let (first_job, first_event) = queued_job(&mut conn, "session-a", proj_a.as_str());
    let (second_job, second_event) = queued_job(&mut conn, "session-b", proj_b.as_str());

    let first = commit_drafted_lesson(
        &mut conn,
        &first_job,
        &lesson(proj_a.as_str(), first_event),
        1,
    )
    .unwrap();
    let second = commit_drafted_lesson(
        &mut conn,
        &second_job,
        &lesson(proj_b.as_str(), second_event),
        2,
    )
    .unwrap();

    assert_ne!(candidate_id(&first), candidate_id(&second));
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_candidates", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 2);
}

#[test]
fn replay_after_review_never_creates_a_second_candidate() {
    for status in ["approved", "dismissed"] {
        let mut conn = memory_v2::migrated_database();
        let proj_replay = memory_v2::project(&conn, "proj_replay").project_id;
        let (job_id, event_id) = queued_job(&mut conn, status, proj_replay.as_str());
        let drafted = lesson(proj_replay.as_str(), event_id);
        let first = commit_drafted_lesson(&mut conn, &job_id, &drafted, 1).unwrap();
        let id = candidate_id(&first);
        conn.execute(
            "UPDATE memory_candidates SET status = ?1 WHERE id = ?2",
            [status, id.as_str()],
        )
        .unwrap();

        let replay = commit_drafted_lesson(&mut conn, &job_id, &drafted, 2).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM memory_candidates", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(candidate_id(&replay), id);
        assert_eq!(count, 1, "{status} candidate replayed as a new row");
    }
}

#[test]
fn skipped_exact_active_lesson_confirms_without_candidate() {
    let mut conn = memory_v2::migrated_database();
    let proj_skip = memory_v2::project(&conn, "proj_skip").project_id;
    let (job_id, event_id) = queued_job(&mut conn, "active-skip", proj_skip.as_str());
    let mut drafted = lesson(proj_skip.as_str(), event_id);
    let memory = insert_memory(
        &mut conn,
        &MemoryDraft::tidy(drafted.lesson.clone().unwrap()).unwrap(),
        &Actor::user(),
        Via::Ui,
        None,
    )
    .unwrap();
    drafted.decision = Some(AgentDecision {
        action: DecisionAction::Skip,
        target_id: None,
    });

    commit_drafted_lesson(&mut conn, &job_id, &drafted, 1).unwrap();

    let candidates: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_candidates", [], |row| {
            row.get(0)
        })
        .unwrap();
    let confirmed: i64 = conn
        .query_row(
            "SELECT confirmed_count FROM memory_usage WHERE memory_id = ?1",
            [&memory.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!((candidates, confirmed), (0, 1));
}

#[test]
fn replayed_exact_active_lesson_does_not_confirm_twice() {
    let mut conn = memory_v2::migrated_database();
    let proj_replay = memory_v2::project(&conn, "proj_replay").project_id;
    let (job_id, event_id) = queued_job(&mut conn, "active-replay", proj_replay.as_str());
    let drafted = lesson(proj_replay.as_str(), event_id);
    let memory = insert_memory(
        &mut conn,
        &MemoryDraft::tidy(drafted.lesson.clone().unwrap()).unwrap(),
        &Actor::user(),
        Via::Ui,
        None,
    )
    .unwrap();

    let first = commit_drafted_lesson(&mut conn, &job_id, &drafted, 1).unwrap();
    let replay = commit_drafted_lesson(&mut conn, &job_id, &drafted, 2).unwrap();
    let confirmed: i64 = conn
        .query_row(
            "SELECT confirmed_count FROM memory_usage WHERE memory_id = ?1",
            [&memory.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(replay, first);
    assert_eq!(confirmed, 1, "replayed writer report confirmed twice");
}

#[test]
fn skipped_exact_archived_lesson_blocks_without_candidate() {
    let mut conn = memory_v2::migrated_database();
    let proj_skip = memory_v2::project(&conn, "proj_skip").project_id;
    let (job_id, event_id) = queued_job(&mut conn, "archived-skip", proj_skip.as_str());
    let mut drafted = lesson(proj_skip.as_str(), event_id);
    let memory = insert_memory(
        &mut conn,
        &MemoryDraft::tidy(drafted.lesson.clone().unwrap()).unwrap(),
        &Actor::user(),
        Via::Ui,
        None,
    )
    .unwrap();
    archive_memory(&mut conn, &memory.id, &Actor::user(), Via::Ui).unwrap();
    drafted.decision = Some(AgentDecision {
        action: DecisionAction::Skip,
        target_id: None,
    });

    commit_drafted_lesson(&mut conn, &job_id, &drafted, 1).unwrap();

    let candidates: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_candidates", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(candidates, 0);
    assert_eq!(count_blocked_attempts(&conn, &memory.id).unwrap(), 1);
}
