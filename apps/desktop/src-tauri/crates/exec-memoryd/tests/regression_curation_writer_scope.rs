//! Writer reports cannot broaden or redirect the trusted story scope at L5.

use exec_memory_protocol::{Actor, DraftedLesson, MemoryDraft, MemoryScopeKind, RawDraft, Via};
use exec_memoryd::curation::{checkpoint, writer::commit_drafted_lesson};
use exec_memoryd::db::{
    queries_memory::insert_memory,
    queries_trajectory::{insert_or_get_trajectory, insert_trajectory_event},
};
use exec_memoryd::queue::job::enqueue_curation;
use serde_json::json;

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn fixture(has_project: bool) -> (memory_v2::TestDatabase, String, String, DraftedLesson) {
    let mut conn = memory_v2::migrated_database();
    let project_id = has_project.then(|| memory_v2::project(&conn, "writer-scope").project_id);
    let trajectory = insert_or_get_trajectory(
        &mut conn,
        "user",
        "pi",
        "writer-scope",
        project_id.as_deref(),
        "workspace",
        1,
        "full_auto",
        "Writer scope",
    )
    .unwrap();
    let event_id = insert_trajectory_event(
        &mut conn,
        &trajectory.id,
        "event",
        "revision",
        0,
        1,
        "tool_result",
        Some("tool"),
        Some("build"),
        Some("The build passed."),
        None,
        "hash",
        false,
        true,
    )
    .unwrap();
    let job_id = enqueue_curation(&mut conn, &trajectory.id, 10).unwrap();
    let scope_kind = if has_project {
        MemoryScopeKind::Project
    } else {
        MemoryScopeKind::UserGlobal
    };
    checkpoint::save(
        &conn,
        &job_id,
        "fingerprint",
        "l4",
        &json!({
            "triage":{"scope":"everywhere"},
            "story":{"scope_kind":scope_kind,"scope_id":project_id,"events":[{"id":event_id}]}
        }),
    )
    .unwrap();
    let lesson = DraftedLesson {
        lesson: Some(RawDraft {
            title: "Verify the request consumers".into(),
            lines: vec!["Find the current consumers and run their build.".into()],
            labels: vec!["build".into(), "request".into()],
            applies_when: None,
            refs: vec![],
            scope_kind,
            scope_id: project_id,
        }),
        evidence_event_ids: vec![event_id],
        decision: None,
        reason: "Recorded build result".into(),
        writer_harness_id: "pi".into(),
    };
    (conn, job_id, trajectory.id, lesson)
}

fn assert_refused_without_effects(
    mut conn: memory_v2::TestDatabase,
    job_id: &str,
    trajectory_id: &str,
    lesson: &DraftedLesson,
) {
    let draft = MemoryDraft::tidy(lesson.lesson.clone().unwrap()).unwrap();
    let memory = insert_memory(&mut conn, &draft, &Actor::user(), Via::Ui, None).unwrap();
    let error = commit_drafted_lesson(&mut conn, job_id, lesson, 42).unwrap_err();
    assert!(error.to_string().contains("scope"), "{error}");
    let candidates: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_candidates", [], |row| {
            row.get(0)
        })
        .unwrap();
    let confirmations: i64 = conn
        .query_row(
            "SELECT COALESCE((SELECT confirmed_count FROM memory_usage WHERE memory_id = ?1), 0)",
            [&memory.id],
            |row| row.get(0),
        )
        .unwrap();
    let (status, judged): (String, Option<i64>) = conn.query_row(
        "SELECT q.status, t.judged_at FROM sync_queue q JOIN trajectories t ON t.id = q.subject_id WHERE q.id = ?1 AND t.id = ?2",
        [job_id, trajectory_id], |row| Ok((row.get(0)?,row.get(1)?))).unwrap();
    assert_eq!(candidates, 0);
    assert_eq!(confirmations, 0);
    let audit: i64 = conn.query_row(
        "SELECT COUNT(*) FROM memory_audit_events WHERE memory_id = ?1 AND action = 'confirmed'",
        [&memory.id], |row| row.get(0)).unwrap();
    assert_eq!(audit, 0);
    assert_eq!((status.as_str(), judged), ("queued", None));
    assert!(checkpoint::load(&conn, job_id).unwrap().is_some());
}

#[test]
fn a_report_cannot_broaden_a_project_story_to_personal() {
    let (conn, job, trajectory, mut lesson) = fixture(true);
    let raw = lesson.lesson.as_mut().unwrap();
    raw.scope_kind = MemoryScopeKind::UserGlobal;
    raw.scope_id = None;
    assert_refused_without_effects(conn, &job, &trajectory, &lesson);
}

#[test]
fn a_report_cannot_redirect_a_project_story_to_another_project() {
    let (conn, job, trajectory, mut lesson) = fixture(true);
    lesson.lesson.as_mut().unwrap().scope_id =
        Some(memory_v2::project(&conn, "foreign").project_id);
    assert_refused_without_effects(conn, &job, &trajectory, &lesson);
}

#[test]
fn matching_project_and_projectless_personal_reports_complete() {
    for has_project in [true, false] {
        let (mut conn, job, _, lesson) = fixture(has_project);
        let result = commit_drafted_lesson(&mut conn, &job, &lesson, 42).unwrap();
        let candidate = result
            .get("candidate_id")
            .and_then(|value| value.as_str())
            .unwrap();
        let (kind, id): (String, Option<String>) = conn
            .query_row(
                "SELECT scope_kind, scope_id FROM memory_candidates WHERE id = ?1",
                [candidate],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        let raw = lesson.lesson.as_ref().unwrap();
        assert_eq!(
            kind,
            if has_project {
                "project"
            } else {
                "user_global"
            }
        );
        assert_eq!(id, raw.scope_id);
    }
}

#[test]
fn a_forged_checkpoint_story_cannot_override_the_trajectory_project() {
    let (conn, job, trajectory, mut lesson) = fixture(true);
    let raw = lesson.lesson.as_mut().unwrap();
    raw.scope_kind = MemoryScopeKind::UserGlobal;
    raw.scope_id = None;
    checkpoint::save(
        &conn,
        &job,
        "fingerprint",
        "l4",
        &json!({
            "story":{"scope_kind":"user_global","scope_id":null}
        }),
    )
    .unwrap();
    assert_refused_without_effects(conn, &job, &trajectory, &lesson);
}
