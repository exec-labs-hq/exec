//! Process and Skip: what a person's decision does to a chat, and what it must never do.
use chrono::Utc;
use exec_memory_protocol::{ChatProcessingState as State, CurationStep, JudgeError, StageResult};
use exec_memoryd::curation::{
    checkpoint, curation_next, curation_report, process_chat, skip_chat, sweep_once, CurationGates,
};
use exec_memoryd::queue::lifecycle::prune_curation_terminal_jobs;

#[path = "support/curation_chat.rs"]
mod chat;

#[test]
fn processing_a_chat_waiting_for_the_schedule_queues_it_now() {
    let mut conn = chat::migrated_database();
    chat::seed(&mut conn, Utc::now().timestamp());
    let id = chat::trajectory_id(&conn);
    conn.execute("DELETE FROM sync_queue", []).unwrap();
    let before = chat::status(&conn, &id);
    assert_eq!(before.state, State::Waiting);
    assert!(before.can_process, "a person may start a chat early");
    let started = process_chat(&mut conn, &CurationGates::default(), &id).unwrap();
    assert_eq!(started.state, State::Waiting);
    assert!(!started.can_process && started.can_skip);
}

#[test]
fn processing_an_unknown_chat_is_not_found() {
    let mut conn = chat::migrated_database();
    assert!(process_chat(&mut conn, &CurationGates::default(), "absent").is_err());
    assert!(skip_chat(&mut conn, "absent").is_err());
}

#[test]
fn processing_twice_keeps_one_active_attempt() {
    let (mut conn, id, _) = chat::seeded();
    let gates = CurationGates::default();
    chat::fail(&mut conn, &gates, "invalid_request");
    process_chat(&mut conn, &gates, &id).unwrap();
    process_chat(&mut conn, &gates, &id).unwrap();
    let active: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sync_queue WHERE status IN ('queued','leased','running','blocked')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(active, 1);
}

#[test]
fn processing_a_backed_off_chat_starts_it_now() {
    let (mut conn, id, _) = chat::seeded();
    conn.execute(
        "UPDATE sync_queue SET status = 'blocked', blocked_reason = 'connection',
                not_before = ?1",
        [Utc::now().timestamp() + 3_600],
    )
    .unwrap();
    let waiting = chat::status(&conn, &id);
    assert_eq!((waiting.state, waiting.can_process), (State::Waiting, true));
    let gates = CurationGates::default();
    gates.classifier_failed(Utc::now().timestamp(), None);
    process_chat(&mut conn, &gates, &id).unwrap();
    assert!(
        gates.classifier_open(Utc::now().timestamp()),
        "the person's request clears backoff"
    );
    let CurationStep::Judge { .. } = curation_next(&mut conn, &gates, Some("model")).unwrap()
    else {
        panic!("the chat must be leased immediately")
    };
}

#[test]
fn a_running_chat_cannot_be_started_again() {
    let (mut conn, id, _) = chat::seeded();
    let gates = CurationGates::default();
    curation_next(&mut conn, &gates, Some("model")).unwrap();
    let before = chat::status(&conn, &id);
    assert_eq!(before.state, State::Processing);
    assert_eq!(process_chat(&mut conn, &gates, &id).unwrap(), before);
}

#[test]
fn processing_after_a_failure_keeps_the_last_finished_stage() {
    let (mut conn, id, _) = chat::seeded();
    let gates = CurationGates::default();
    let job = chat::fail(&mut conn, &gates, "invalid_request");
    let (_, fingerprint) = checkpoint::subject_and_fingerprint(&conn, &job).unwrap();
    let data = serde_json::json!({ "triage": "retained" });
    checkpoint::save(&conn, &job, &fingerprint, "l2", &data).unwrap();
    process_chat(&mut conn, &gates, &id).unwrap();
    assert_eq!(
        chat::job_status(&conn, &job),
        "queued",
        "the same attempt resumes"
    );
    let kept = checkpoint::load(&conn, &job).unwrap().unwrap();
    assert_eq!((kept.stage.as_str(), kept.data), ("l2", data));
}

#[test]
fn a_changed_queued_chat_restarts_before_reusing_an_old_checkpoint() {
    let (mut conn, _, _) = chat::seeded();
    let job: String = conn
        .query_row("SELECT id FROM sync_queue", [], |r| r.get(0))
        .unwrap();
    let (_, fingerprint) = checkpoint::subject_and_fingerprint(&conn, &job).unwrap();
    checkpoint::save(&conn, &job, &fingerprint, "l2", &serde_json::json!({})).unwrap();
    chat::add_message(&conn);
    let CurationStep::Judge { stage, .. } =
        curation_next(&mut conn, &CurationGates::default(), Some("test-model")).unwrap()
    else {
        panic!("expected a check")
    };
    assert_eq!(stage, exec_memory_protocol::Stage::L1);
}

#[test]
fn a_chat_whose_result_is_unconfirmed_cannot_be_processed_even_after_skipping() {
    let (mut conn, id, now) = chat::seeded();
    let gates = CurationGates::default();
    chat::fail(&mut conn, &gates, "idempotency_outcome_unknown");
    let held = chat::status(&conn, &id);
    assert_eq!(
        (held.state, held.can_process, held.can_skip),
        (State::CouldntFinish, false, true)
    );
    assert_eq!(process_chat(&mut conn, &gates, &id).unwrap(), held);
    let skipped = skip_chat(&mut conn, &id).unwrap();
    assert_eq!(
        (skipped.state, skipped.can_process),
        (State::Skipped, false)
    );
    assert_eq!(process_chat(&mut conn, &gates, &id).unwrap(), skipped);
    prune_curation_terminal_jobs(&conn, 0).unwrap();
    assert_eq!(sweep_once(&mut conn, now + 60).unwrap(), 0);
    assert!(exec_memoryd::queue::job::enqueue_curation(&mut conn, &id, 100).is_err());
}

#[test]
fn skipping_a_running_chat_fences_its_late_result() {
    let (mut conn, id, _) = chat::seeded();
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
    skip_chat(&mut conn, &id).unwrap();
    assert!(curation_report(
        &mut conn,
        &gates,
        &job_id,
        stage,
        &report_token,
        StageResult::Judge(Err(JudgeError::Invalid("late".into())))
    )
    .is_err());
    assert_eq!(chat::status(&conn, &id).state, State::Skipped);
}

#[test]
fn a_failed_search_update_can_be_retried_without_a_chat_id() {
    let mut conn = chat::migrated_database();
    conn.execute(
        "INSERT INTO sync_queue(id,work_kind,reason,status,created_at,updated_at)
        VALUES('index','reindex','test','failed',1,1)",
        [],
    )
    .unwrap();
    assert!(exec_memoryd::curation::retry_index_job(&mut conn, "index").unwrap());
    assert_eq!(chat::job_status(&conn, "index"), "queued");
    assert!(!exec_memoryd::curation::retry_index_job(&mut conn, "absent").unwrap());
}
