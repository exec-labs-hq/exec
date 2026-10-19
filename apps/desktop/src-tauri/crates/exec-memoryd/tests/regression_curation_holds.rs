//! A chat that stopped, failed or was skipped stays that way until it has new messages.
use chrono::Utc;
use exec_memory_protocol::{ChatProcessingState as State, CurationStep, JudgeError, StageResult};
use exec_memoryd::curation::{
    checkpoint, curation_next, curation_report, skip_chat, sweep_once, CurationGates,
};
use exec_memoryd::queue::lifecycle::{fail_or_requeue, prune_curation_terminal_jobs};

#[path = "support/curation_chat.rs"]
mod chat;

#[test]
fn a_failed_chat_is_held_and_survives_queue_cleanup() {
    let (mut conn, id, now) = chat::seeded();
    chat::fail(&mut conn, &CurationGates::default(), "invalid_request");
    prune_curation_terminal_jobs(&conn, 0).unwrap();
    let held = chat::status(&conn, &id);
    assert_eq!(held.state, State::CouldntFinish);
    assert_eq!(
        sweep_once(&mut conn, now + 60).unwrap(),
        0,
        "the scan leaves it alone"
    );
}

#[test]
fn skipping_does_not_claim_the_chat_was_reviewed() {
    let (mut conn, id, now) = chat::seeded();
    chat::fail(&mut conn, &CurationGates::default(), "invalid_request");
    let skipped = skip_chat(&mut conn, &id).unwrap();
    assert_eq!(
        (skipped.state, skipped.can_process, skipped.can_skip),
        (State::Skipped, true, false)
    );
    prune_curation_terminal_jobs(&conn, 0).unwrap();
    assert_eq!(sweep_once(&mut conn, now + 60).unwrap(), 0);
    let reviewed: Option<i64> = conn
        .query_row("SELECT judged_at FROM trajectories", [], |r| r.get(0))
        .unwrap();
    assert_eq!(reviewed, None);
}

#[test]
fn a_skip_persists_after_restart_but_new_messages_can_be_checked() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("exec.db");
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    chat::configure(&mut conn, root.path());
    let now = Utc::now().timestamp();
    chat::seed(&mut conn, now);
    let id = chat::trajectory_id(&conn);
    chat::fail(&mut conn, &CurationGates::default(), "invalid_request");
    skip_chat(&mut conn, &id).unwrap();
    drop(conn);
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    assert_eq!(sweep_once(&mut conn, now + 60).unwrap(), 0);
    chat::new_message(&mut conn, &id);
    assert_eq!(sweep_once(&mut conn, now + 60).unwrap(), 1);
}

#[test]
fn every_way_a_curation_attempt_can_fail_is_held() {
    // A judge failure.
    let (mut conn, id, _) = chat::seeded();
    chat::fail(&mut conn, &CurationGates::default(), "invalid_request");
    assert_eq!(chat::status(&conn, &id).state, State::CouldntFinish);

    // An attempt with a stage this version does not know.
    let (mut conn, id, _) = chat::seeded();
    let job: String = conn
        .query_row("SELECT id FROM sync_queue", [], |r| r.get(0))
        .unwrap();
    let (_, fingerprint) = checkpoint::subject_and_fingerprint(&conn, &job).unwrap();
    checkpoint::save(&conn, &job, &fingerprint, "bogus", &serde_json::json!({})).unwrap();
    curation_next(&mut conn, &CurationGates::default(), Some("model")).unwrap();
    let invalid = chat::status(&conn, &id);
    assert_eq!(
        (invalid.state, invalid.reason.as_deref()),
        (State::CouldntFinish, Some("invalid_curation_stage"))
    );

    // Unusable writer output once the attempts are used up.
    let (mut conn, id, _) = chat::seeded();
    conn.execute("UPDATE sync_queue SET max_attempts = 1", [])
        .unwrap();
    curation_next(&mut conn, &CurationGates::default(), Some("model")).unwrap();
    let job: String = conn
        .query_row("SELECT id FROM sync_queue", [], |r| r.get(0))
        .unwrap();
    assert!(!fail_or_requeue(&mut conn, &job, "bad_output").unwrap());
    let exhausted = chat::status(&conn, &id);
    assert_eq!(
        (exhausted.state, exhausted.reason.as_deref()),
        (State::CouldntFinish, Some("bad_output"))
    );
}

#[test]
fn a_failure_on_an_old_snapshot_does_not_hold_newer_messages() {
    let (mut conn, id, now) = chat::seeded();
    let gates = CurationGates::default();
    let CurationStep::Judge {
        job_id,
        stage,
        report_token,
        ..
    } = curation_next(&mut conn, &gates, Some("test-model")).unwrap()
    else {
        panic!("expected a check")
    };
    chat::add_message(&conn);
    curation_report(
        &mut conn,
        &gates,
        &job_id,
        stage,
        &report_token,
        StageResult::Judge(Err(JudgeError::Invalid("invalid_request".into()))),
    )
    .unwrap();
    assert_eq!(chat::status(&conn, &id).state, State::Waiting);
    assert_eq!(
        sweep_once(&mut conn, now + 60).unwrap(),
        1,
        "the new messages are still eligible"
    );
}

#[test]
fn new_messages_release_a_failure_and_a_protected_hold() {
    for code in ["invalid_request", "idempotency_outcome_unknown"] {
        let (mut conn, id, _) = chat::seeded();
        chat::fail(&mut conn, &CurationGates::default(), code);
        assert_eq!(chat::status(&conn, &id).state, State::CouldntFinish);
        chat::new_message(&mut conn, &id);
        assert_eq!(chat::status(&conn, &id).state, State::Waiting, "{code}");
    }
}

#[test]
fn finishing_a_check_clears_any_residual_hold_so_the_chat_reports_done() {
    let (mut conn, id, now) = chat::seeded();
    curation_next(&mut conn, &CurationGates::default(), Some("model")).unwrap();
    let job: String = conn
        .query_row("SELECT id FROM sync_queue", [], |r| r.get(0))
        .unwrap();
    conn.execute(
        "UPDATE trajectories SET processing_hold = 'failed', processing_hold_code = 'bad_output', processing_hold_at = 1 WHERE id = ?1",
        [&id],
    )
    .unwrap();
    checkpoint::finish_terminal(&mut conn, &job, serde_json::json!({ "suggested": 0 }), now)
        .unwrap();
    assert_eq!(chat::status(&conn, &id).state, State::Done);
}
