//! A pause is one transaction and one reason: the Run, the schedule, the
//! timeline, and the inbox row agree, or none of them changed.

use super::pause_fixtures::{facts, fixture, pause, text, NOW};
use crate::loops::failure::PauseCode;
#[test]
fn a_pause_settles_the_run_closes_children_and_stops_its_job() {
    let store = fixture(Some("enabled"), None);
    let outcome = pause(&store, PauseCode::ProviderRateLimited, "429 slow down", NOW);
    assert!(outcome.newly_paused);
    assert_eq!(outcome.conversation_id.as_deref(), Some("conv-1"));
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(
            &connection,
            "SELECT phase||'|'||outcome||'|'||pause_code||'|'||children_closed_at_ms FROM runs"
        ),
        format!("settled|failed|provider_rate_limited|{NOW}")
    );
    assert!(text(&connection, "SELECT pause_summary FROM runs").contains("429 slow down"));
    assert_eq!(text(&connection, "SELECT state FROM run_jobs"), "cancelled");
}

#[test]
fn the_time_limit_ends_the_run_as_time_limit_exceeded() {
    let store = fixture(Some("enabled"), None);
    pause(&store, PauseCode::TimeLimit, "", NOW);
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(&connection, "SELECT outcome FROM runs"),
        "time_limit_exceeded"
    );
}

#[test]
fn an_active_schedule_is_paused_by_the_system_and_stops_being_due() {
    let store = fixture(Some("enabled"), None);
    pause(&store, PauseCode::NetworkUnavailable, "dns", NOW);
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(
            &connection,
            "SELECT schedule_state||'|'||pause_source||'|'||pause_reason||'|'||paused_pursuit_id||'|'||COALESCE(next_due_at_ms,'none') FROM loops"
        ),
        "paused|system|network_unavailable|pursuit-1|none"
    );
}

#[test]
fn a_hand_pause_is_never_overwritten() {
    let store = fixture(Some("paused"), Some("user"));
    pause(&store, PauseCode::AgentCrashed, "exit 9", NOW);
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(&connection, "SELECT pause_source||'|'||COALESCE(pause_reason,'-')||'|'||COALESCE(paused_pursuit_id,'-') FROM loops"),
        "user|-|-"
    );
}

#[test]
fn a_loop_without_a_schedule_has_only_its_pursuit_paused() {
    let store = fixture(None, None);
    pause(&store, PauseCode::AgentCrashed, "exit 9", NOW);
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(
            &connection,
            "SELECT COALESCE(schedule_state,'none')||'|'||COALESCE(pause_source,'none') FROM loops"
        ),
        "none|none"
    );
    assert_eq!(text(&connection, "SELECT phase FROM runs"), "settled");
}

#[test]
fn a_pause_writes_one_event_and_one_inbox_row_with_the_actual_issue() {
    let store = fixture(Some("enabled"), None);
    pause(&store, PauseCode::ProviderAuth, "401 key refused", NOW);
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(&connection, "SELECT kind||'|'||code FROM loop_run_events"),
        "pause|provider_auth"
    );
    assert_eq!(text(&connection, "SELECT COUNT(*) FROM notifications"), "1");
    assert_eq!(
        text(
            &connection,
            "SELECT kind||'|'||subject_kind||'|'||subject_id||'|'||dedupe_key FROM notifications"
        ),
        "loops.run.failed|run|run-1|loops.run.failed:pursuit-1:provider_auth"
    );
    let params: serde_json::Value =
        serde_json::from_str(&text(&connection, "SELECT params FROM notifications")).unwrap();
    assert_eq!(params["loopId"], "loop-1");
    assert_eq!(params["runId"], "run-1");
    assert_eq!(params["title"], "Nightly paused: agent not signed in");
    assert!(params["issue"]
        .as_str()
        .unwrap()
        .contains("401 key refused"));
    assert!(params["next"].as_str().unwrap().contains("Resume Run"));
    assert_eq!(params["awaitingInput"], false);
}

#[test]
fn a_question_pause_asks_for_an_answer() {
    let store = fixture(Some("enabled"), None);
    pause(
        &store,
        PauseCode::Blocked,
        "Which registry should I publish to?",
        NOW,
    );
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(&connection, "SELECT kind FROM notifications"),
        "loops.run.blocked"
    );
    let params: serde_json::Value =
        serde_json::from_str(&text(&connection, "SELECT params FROM notifications")).unwrap();
    assert_eq!(params["awaitingInput"], true);
    assert!(params["issue"].as_str().unwrap().contains("Which registry"));
}

#[test]
fn the_first_reason_wins_and_a_later_cause_is_only_an_event() {
    let store = fixture(Some("enabled"), None);
    pause(&store, PauseCode::ProviderRateLimited, "429", NOW);
    let again = pause(&store, PauseCode::CloseFailed, "", NOW + 5);
    assert!(!again.newly_paused);
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(&connection, "SELECT pause_code FROM runs"),
        "provider_rate_limited"
    );
    assert_eq!(text(&connection, "SELECT COUNT(*) FROM notifications"), "1");
    assert_eq!(
        text(&connection, "SELECT COUNT(*) FROM loop_run_events"),
        "2"
    );
    assert_eq!(
        text(&connection, "SELECT version FROM runs"),
        "2",
        "settled once"
    );
}

#[test]
fn a_settled_run_that_did_not_pause_is_left_alone() {
    let store = fixture(Some("enabled"), None);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='settled',outcome='succeeded',ended_at_ms=5",
            [],
        )
        .unwrap();
    let outcome = pause(&store, PauseCode::AgentCrashed, "late", NOW);
    assert!(!outcome.newly_paused);
    let connection = store.lock_connection().unwrap();
    assert_eq!(text(&connection, "SELECT COUNT(*) FROM notifications"), "0");
    assert_eq!(
        text(&connection, "SELECT COUNT(*) FROM loop_run_events"),
        "0"
    );
    assert_eq!(text(&connection, "SELECT outcome FROM runs"), "succeeded");
}

#[test]
fn another_users_run_and_a_run_without_a_pursuit_are_unavailable() {
    let store = fixture(Some("enabled"), None);
    assert!(store
        .pause_pursuit(
            "user-2",
            "run-1",
            PauseCode::AgentCrashed,
            &facts("x"),
            None,
            NOW
        )
        .is_err());
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET pursuit_id=NULL", [])
        .unwrap();
    assert!(store
        .pause_pursuit(
            "user-1",
            "run-1",
            PauseCode::AgentCrashed,
            &facts("x"),
            None,
            NOW
        )
        .is_err());
}

#[test]
fn a_secret_in_the_error_reaches_neither_the_run_nor_the_inbox() {
    let store = fixture(Some("enabled"), None);
    pause(
        &store,
        PauseCode::NetworkUnavailable,
        "fatal: https://me:ghp_topsecret@github.com/a/b unreachable under /Users/ada/code",
        NOW,
    );
    let connection = store.lock_connection().unwrap();
    for sql in [
        "SELECT pause_summary FROM runs",
        "SELECT pause_detail FROM runs",
        "SELECT params FROM notifications",
        "SELECT text FROM loop_run_events",
    ] {
        let value = text(&connection, sql);
        assert!(
            !value.contains("ghp_topsecret") && !value.contains("me:"),
            "{sql}: {value}"
        );
    }
}

#[test]
fn a_failed_write_inside_the_pause_leaves_no_trace() {
    let store = fixture(Some("enabled"), None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER refuse_notice BEFORE INSERT ON notifications
             BEGIN SELECT RAISE(ABORT,'inbox unavailable'); END;",
        )
        .unwrap();
    assert!(store
        .pause_pursuit(
            "user-1",
            "run-1",
            PauseCode::AgentCrashed,
            &facts("x"),
            None,
            NOW
        )
        .is_err());
    let connection = store.lock_connection().unwrap();
    assert_eq!(text(&connection, "SELECT phase FROM runs"), "running");
    assert_eq!(
        text(&connection, "SELECT schedule_state FROM loops"),
        "enabled"
    );
    assert_eq!(
        text(&connection, "SELECT COUNT(*) FROM loop_run_events"),
        "0"
    );
    assert_eq!(text(&connection, "SELECT state FROM run_jobs"), "queued");
}

#[test]
fn a_pause_before_any_work_tree_exists_settles_a_run_that_has_no_thread() {
    let store = fixture(Some("enabled"), None);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='queued',thread_id=NULL,parent_conversation_id=NULL",
            [],
        )
        .unwrap();
    let outcome = pause(
        &store,
        PauseCode::NetworkUnavailable,
        "could not resolve host",
        NOW,
    );
    assert!(outcome.newly_paused && outcome.thread_id.is_none());
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(
            &connection,
            "SELECT phase||'|'||COALESCE(thread_id,'none') FROM runs"
        ),
        "settled|none"
    );
}
