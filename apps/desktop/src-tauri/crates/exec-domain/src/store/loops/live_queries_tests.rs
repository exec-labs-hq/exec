//! Live-session health and reminder query regressions.

use super::pause_fixtures::{fixture, NOW};
use crate::store::Store;

fn turn(store: &Store, ordinal: i64, terminal: Option<&str>) {
    let connection = store.lock_connection().unwrap();
    connection
        .execute_batch(&format!(
            "INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,created_at)
               VALUES('item-{ordinal}','conv-1','user-1',{ordinal},'user','user_message','human_provided',1);
             INSERT INTO conversation_turns(id,conversation_id,user_item_id,ordinal,harness_id,started_at,terminal_state,created_at)
               VALUES('turn-{ordinal}','conv-1','item-{ordinal}',{ordinal},'codex',1,{},1);",
            terminal.map_or("NULL".to_string(), |state| format!("'{state}'"))
        ))
        .unwrap();
}

#[test]
fn an_idle_agent_that_has_not_reported_is_found_once_per_unhandled_turn() {
    let store = fixture(Some("enabled"), None);
    assert!(
        store.runs_awaiting_report(10).unwrap().is_empty(),
        "no turn yet"
    );
    turn(&store, 1, None);
    assert!(
        store.runs_awaiting_report(10).unwrap().is_empty(),
        "a turn in flight is never interrupted"
    );
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversation_turns SET terminal_state='completed'",
            [],
        )
        .unwrap();
    let found = store.runs_awaiting_report(10).unwrap();
    assert_eq!(
        (
            found.len(),
            found[0].run_id.as_str(),
            found[0].reminders_sent
        ),
        (1, "run-1", 0)
    );
    assert!(store.record_reminder("run-1", 0, NOW).unwrap());
    assert!(
        store.runs_awaiting_report(10).unwrap().is_empty(),
        "reminded, and its turn has not started yet"
    );
    turn(&store, 2, None);
    assert!(
        store.runs_awaiting_report(10).unwrap().is_empty(),
        "the reminder's turn is working"
    );
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversation_turns SET terminal_state='completed'",
            [],
        )
        .unwrap();
    assert_eq!(store.runs_awaiting_report(10).unwrap()[0].reminders_sent, 1);
}

#[test]
fn a_run_that_reported_or_is_not_working_is_never_nagged() {
    let store = fixture(Some("enabled"), None);
    turn(&store, 1, Some("completed"));
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET verdict='continue'", [])
        .unwrap();
    assert!(store.runs_awaiting_report(10).unwrap().is_empty());
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET verdict=NULL,phase='preparing'", [])
        .unwrap();
    assert!(store.runs_awaiting_report(10).unwrap().is_empty());
}

#[test]
fn the_health_of_a_working_run_shows_its_session_work_tree_and_last_turn() {
    let store = fixture(Some("enabled"), None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE conversations SET state='working',updated_at=500;")
        .unwrap();
    turn(&store, 1, Some("failed"));
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,text_content,created_at)
           VALUES('err-1','conv-1','user-1',9,'harness','error','harness_generated','429 Too Many Requests',900);",
    ).unwrap();
    let health = store.running_run_health(10).unwrap();
    assert_eq!(health.len(), 1);
    let run = &health[0];
    assert_eq!(
        (
            run.conversation_state.as_str(),
            run.thread_state.as_deref(),
            run.worktree_path.as_deref()
        ),
        ("working", Some("active"), Some("/tmp/exec-1"))
    );
    assert_eq!(
        (
            run.last_turn_state.as_deref(),
            run.last_error.as_deref(),
            run.last_activity_s
        ),
        (Some("failed"), Some("429 Too Many Requests"), 900)
    );
    store.lock_connection().unwrap().execute_batch("DELETE FROM conversation_turns; DELETE FROM conversation_items; UPDATE threads SET deleted_at=5;").unwrap();
    let health = store.running_run_health(10).unwrap();
    assert_eq!(
        health[0].thread_state, None,
        "a deleted thread is a missing one"
    );
}

#[test]
fn a_failed_turn_is_not_reminded_as_if_it_succeeded() {
    let store = fixture(Some("enabled"), None);
    turn(&store, 1, Some("failed"));
    assert!(store.runs_awaiting_report(10).unwrap().is_empty());
}

#[test]
fn archived_loops_do_not_keep_reopening_paused_alerts() {
    let store = super::pause_fixtures::fixture(Some("enabled"), None);
    store
        .pause_pursuit(
            "user-1",
            "run-1",
            crate::loops::failure::PauseCode::AgentError,
            &crate::loops::failure::PauseFacts::default(),
            None,
            super::pause_fixtures::NOW,
        )
        .unwrap();
    assert_eq!(store.open_run_conditions("user-1").unwrap().len(), 1);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE loops SET archived_at_ms=1")
        .unwrap();
    assert!(store.open_run_conditions("user-1").unwrap().is_empty());
}
