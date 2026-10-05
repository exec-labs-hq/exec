//! A pause is one transaction and one reason: the Run, the schedule, the
//! timeline, and the inbox row agree, or none of them changed.

use rusqlite::{params, Connection};

use crate::loops::failure::{PauseCode, PauseFacts};
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn fixture(schedule_state: Option<&str>, pause_source: Option<&str>) -> Store {
    let store = Store::open_in_memory().unwrap();
    {
        let connection = store.lock_connection().unwrap();
        connection
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
                   VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
                   VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
                 INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
                   VALUES('conv-1','thread-1','user-1','One','codex',1,1);",
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,schedule_json,
                                   schedule_state,time_limit_seconds,next_due_at_ms,pause_source,created_at_ms,updated_at_ms)
                 VALUES('loop-1','user-1','','repo-1','nightly','Nightly','Keep CI green',
                        ?1,?2,3600,?3,?4,1,1)",
                params![
                    schedule_state.map(|_| r#"{"times":["07:00"],"weekdays":127,"timezone":"UTC"}"#),
                    schedule_state,
                    schedule_state.filter(|state| *state == "enabled").map(|_| NOW + 1000),
                    pause_source,
                ],
            )
            .unwrap();
        connection
            .execute_batch(
                "INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                                  thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                                  report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id)
                   VALUES('run-1','loop-1',1,'user-1','','repo-1',1,'schedule','thread-1','conv-1','running','b',60,1,1,1,'pursuit-1');
                 INSERT INTO run_jobs(run_id,state,created_at_ms,updated_at_ms) VALUES('run-1','queued',1,1);",
            )
            .unwrap();
    }
    store
}

fn facts(error: &str) -> PauseFacts {
    PauseFacts {
        agent: Some("Codex".into()),
        error: Some(error.into()),
        ..PauseFacts::default()
    }
}

fn text(connection: &Connection, sql: &str) -> String {
    connection
        .query_row(&format!("SELECT CAST(({sql}) AS TEXT)"), [], |row| {
            row.get(0)
        })
        .unwrap_or_else(|_| "NULL".to_string())
}

fn pause(store: &Store, code: PauseCode, error: &str, now: i64) -> super::PauseOutcome {
    store
        .pause_pursuit("user-1", "run-1", code, &facts(error), None, now)
        .unwrap()
}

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
        text(&connection, "SELECT kind||'|'||subject_kind||'|'||subject_id||'|'||organization_id||'|'||dedupe_key FROM notifications"),
        "loops.run.failed|run|run-1||loops.run.failed:pursuit-1:provider_auth"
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
fn events_keep_only_the_most_recent_two_hundred() {
    let store = fixture(Some("enabled"), None);
    let connection = store.lock_connection().unwrap();
    for index in 0..250 {
        super::super::loops::events::append_event(
            &connection,
            "run-1",
            "note",
            None,
            &format!("n{index}"),
            NOW,
        )
        .unwrap();
    }
    assert_eq!(
        text(&connection, "SELECT COUNT(*) FROM loop_run_events"),
        "200"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT text FROM loop_run_events ORDER BY seq LIMIT 1"
        ),
        "n50"
    );
}

#[test]
fn the_reconcile_keeps_the_very_row_the_pause_wrote() {
    let store = fixture(Some("enabled"), None);
    pause(&store, PauseCode::ProviderAuth, "401 key refused", NOW);
    let before = {
        let connection = store.lock_connection().unwrap();
        text(
            &connection,
            "SELECT id||'|'||params||'|'||version FROM notifications",
        )
    };
    assert_eq!(
        store.run_organizations("user-1").unwrap(),
        [""],
        "the local partition is reconciled"
    );
    let open = store.open_run_conditions("user-1").unwrap();
    assert_eq!(open.len(), 1);
    let write = super::paused_condition_notification(&open[0]).expect("paused rows rebuild");
    store
        .reconcile_notifications("user-1", "", "loops", &[write], NOW + 60_000)
        .unwrap();
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(
            &connection,
            "SELECT id||'|'||params||'|'||version FROM notifications"
        ),
        before,
        "an unchanged re-observation changes nothing"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT COALESCE(resolved_at_ms,'open') FROM notifications"
        ),
        "open"
    );
}

#[test]
fn an_acknowledged_pause_closes_its_alert_and_keeps_it_readable() {
    let store = fixture(Some("enabled"), None);
    pause(&store, PauseCode::ProviderAuth, "401", NOW);
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET acknowledged_at_ms=?1", [NOW + 1])
        .unwrap();
    assert!(store.open_run_conditions("user-1").unwrap().is_empty());
    store
        .reconcile_notifications("user-1", "", "loops", &[], NOW + 2)
        .unwrap();
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(&connection, "SELECT resolved_at_ms FROM notifications"),
        (NOW + 2).to_string()
    );
    assert_eq!(text(&connection, "SELECT COUNT(*) FROM notifications"), "1");
}

#[test]
fn more_than_one_page_of_paused_runs_is_read_in_full() {
    let store = fixture(Some("enabled"), None);
    {
        let connection = store.lock_connection().unwrap();
        let mut statement = connection
            .prepare(
                "INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                                  thread_id,phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,
                                  created_at_ms,updated_at_ms,pursuit_id,pause_code,pause_summary,ended_at_ms)
                 VALUES(?1,'loop-1',1,'user-1','','repo-1',?2,'schedule','thread-1','settled','failed','b',60,1,1,1,
                        ?1,'agent_crashed','crashed',1)",
            )
            .unwrap();
        for index in 2..=450_i64 {
            statement
                .execute(params![format!("run-{index:04}"), index])
                .unwrap();
        }
    }
    let open = store.open_run_conditions("user-1").unwrap();
    assert_eq!(open.len(), 449, "the page boundary loses nothing");
    let mut ids: Vec<_> = open
        .iter()
        .map(|condition| condition.run_id.clone())
        .collect();
    ids.dedup();
    assert_eq!(ids.len(), 449, "and repeats nothing");
}
