//! T12: L1 gates and L2 code tagging must remain deterministic and resumable.

use std::collections::BTreeMap;

use exec_memory_protocol::{Answer, CurationStep, JudgeAnswers, Stage, StageResult};
use exec_memoryd::curation::{curation_next, curation_report, CurationGates};
use exec_memoryd::db::queries_trajectory::{insert_or_get_trajectory, insert_trajectory_event};
use exec_memoryd::queue::job::enqueue_curation;
use serde_json::Value;

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn answer(choice: Option<&str>, noul: Option<f64>) -> Answer {
    Answer {
        choice: choice.map(str::to_string),
        noul,
        ..Answer::default()
    }
}

fn triage_answers(outcome: &str) -> JudgeAnswers {
    let answers = BTreeMap::from([
        ("outcome".into(), answer(Some(outcome), None)),
        ("reusable".into(), answer(None, Some(1.0))),
        ("evidence".into(), answer(None, Some(1.0))),
        ("sensitive".into(), answer(None, Some(0.0))),
        ("scope".into(), answer(Some("project"), None)),
    ]);
    JudgeAnswers {
        model: "test".into(),
        answers,
        cost_usd: None,
    }
}

fn seeded_job() -> (memory_v2::TestDatabase, String) {
    let mut conn = memory_v2::migrated_database();
    let proj_curation = memory_v2::project(&conn, "proj_curation").project_id;
    let trajectory = insert_or_get_trajectory(
        &mut conn,
        "user",
        "codex",
        "curation-triage",
        Some(proj_curation.as_str()),
        "workspace",
        1,
        "full_auto",
        "Triage regression",
    )
    .unwrap();
    for (sequence, text) in [
        "please fix this error",
        "retrying the build",
        "error: build failed",
        "fixed the missing dependency",
        "tests passed",
        "verified the fix",
    ]
    .into_iter()
    .enumerate()
    {
        insert_trajectory_event(
            &mut conn,
            &trajectory.id,
            &format!("key-{sequence}"),
            &format!("rev-{sequence}"),
            sequence as u32,
            sequence as i64,
            "message",
            Some(if sequence == 0 { "user" } else { "agent" }),
            None,
            Some(text),
            None,
            &format!("hash-{sequence}"),
            false,
            true,
        )
        .unwrap();
    }
    let job_id = enqueue_curation(&mut conn, &trajectory.id, 10).unwrap();
    (conn, job_id)
}

fn l1_step(conn: &mut rusqlite::Connection, gates: &CurationGates) -> (String, String) {
    match curation_next(conn, gates, Some("test-model")).unwrap() {
        CurationStep::Judge {
            job_id,
            stage: Stage::L1,
            report_token,
            ..
        } => (job_id, report_token),
        other => panic!("expected L1 judge step, got {other:?}"),
    }
}

#[test]
fn failed_task_is_stored_as_a_fail_closed_triage_gate() {
    let (mut conn, expected_job) = seeded_job();
    let gates = CurationGates::default();
    let (job_id, report_token) = l1_step(&mut conn, &gates);
    assert_eq!(job_id, expected_job);
    curation_report(
        &mut conn,
        &gates,
        &job_id,
        Stage::L1,
        &report_token,
        StageResult::Judge(Ok(triage_answers("failed"))),
    )
    .unwrap();

    let (status, judgement): (String, String) = conn
        .query_row(
            "SELECT q.status, t.judgement_json FROM sync_queue q
             JOIN trajectories t ON t.id = q.subject_id WHERE q.id = ?1",
            [&job_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(status, "complete");
    let judgement: Value = serde_json::from_str(&judgement).unwrap();
    assert_eq!(judgement["gate_reason"]["kind"], "task_not_succeeded");
}

#[test]
fn stale_l1_report_does_not_replace_l2_checkpoint() {
    let (mut conn, _) = seeded_job();
    let gates = CurationGates::default();
    let (job_id, report_token) = l1_step(&mut conn, &gates);
    let result = StageResult::Judge(Ok(triage_answers("succeeded")));
    curation_report(
        &mut conn,
        &gates,
        &job_id,
        Stage::L1,
        &report_token,
        result.clone(),
    )
    .unwrap();

    let before: (String, String) = conn
        .query_row(
            "SELECT status, stage FROM sync_queue WHERE id = ?1",
            [&job_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(before, ("queued".into(), "l2".into()));
    assert!(curation_report(&mut conn, &gates, &job_id, Stage::L1, &report_token, result).is_err());
    let after: (String, String) = conn
        .query_row(
            "SELECT status, stage FROM sync_queue WHERE id = ?1",
            [&job_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(after, before);
}

#[test]
fn failed_checkpoint_does_not_record_classifier_cost() {
    let (mut conn, _) = seeded_job();
    let gates = CurationGates::default();
    let (job_id, report_token) = l1_step(&mut conn, &gates);
    conn.execute_batch(
        "CREATE TRIGGER fail_curation_checkpoint BEFORE INSERT ON curation_checkpoints
         BEGIN SELECT RAISE(FAIL, 'checkpoint write failed'); END;",
    )
    .unwrap();
    let mut answers = triage_answers("succeeded");
    answers.cost_usd = Some("0.25".into());

    assert!(curation_report(
        &mut conn,
        &gates,
        &job_id,
        Stage::L1,
        &report_token,
        StageResult::Judge(Ok(answers)),
    )
    .is_err());
    let (cost, status): (String, String) = conn
        .query_row(
            "SELECT u.cost_usd, q.status FROM judge_usage u CROSS JOIN sync_queue q WHERE q.id = ?1",
            [&job_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(cost, "0");
    assert_eq!(status, "running");
}

#[test]
fn reclaimed_l1_lease_rejects_the_previous_report_token() {
    let (mut conn, _) = seeded_job();
    let gates = CurationGates::default();
    let (job_id, stale_token) = l1_step(&mut conn, &gates);
    conn.execute(
        "UPDATE sync_queue SET status = 'queued', lease_owner = NULL, lease_expiry = NULL
         WHERE id = ?1",
        [&job_id],
    )
    .unwrap();
    let (same_job, current_token) = l1_step(&mut conn, &gates);
    assert_eq!(same_job, job_id);
    assert_ne!(stale_token, current_token);
    let result = StageResult::Judge(Ok(triage_answers("succeeded")));
    assert!(curation_report(
        &mut conn,
        &gates,
        &job_id,
        Stage::L1,
        &stale_token,
        result.clone(),
    )
    .is_err());
    curation_report(
        &mut conn,
        &gates,
        &job_id,
        Stage::L1,
        &current_token,
        result,
    )
    .unwrap();
}

#[test]
fn code_pre_tags_skip_l2_classifier_and_preserve_writer_scope() {
    let (mut conn, _) = seeded_job();
    let proj_curation = memory_v2::project(&conn, "proj_curation").project_id;
    let gates = CurationGates::default();
    let (job_id, report_token) = l1_step(&mut conn, &gates);
    curation_report(
        &mut conn,
        &gates,
        &job_id,
        Stage::L1,
        &report_token,
        StageResult::Judge(Ok(triage_answers("succeeded"))),
    )
    .unwrap();

    assert!(matches!(
        curation_next(&mut conn, &gates, Some("test-model")).unwrap(),
        CurationStep::Idle { .. }
    ));
    assert!(matches!(
        curation_next(&mut conn, &gates, Some("test-model")).unwrap(),
        CurationStep::Idle { .. }
    ));
    let CurationStep::Write { request, .. } =
        curation_next(&mut conn, &gates, Some("test-model")).unwrap()
    else {
        panic!("code tags should advance directly to the writer");
    };
    assert_eq!(request.story["scope_kind"], "project");
    assert_eq!(request.story["scope_id"], proj_curation.as_str());
    let tagged: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM trajectory_events WHERE story_role_source = 'code'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(tagged, 6, "all story events were locally classified");
}
