//! An agent that ends its turn without reporting: reminded twice, then the
//! Run ends by itself, and two such Runs in a row stop the pursuit.

use super::pause_fixtures::{fixture, text, NOW};
use super::UnreportedOutcome;
use crate::loops::failure::PauseCode;
use crate::store::Store;

fn running() -> Store {
    let store = fixture(Some("enabled"), None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "UPDATE loops SET harness_id='codex',plan_policy='none' WHERE id='loop-1';
             UPDATE runs SET pursuit_deadline_at_ms={}, trigger='manual' WHERE id='run-1';",
            NOW + 3_600_000
        ))
        .unwrap();
    store
}

fn settle(store: &Store, run: &str, now: i64) -> UnreportedOutcome {
    store.settle_unreported("user-1", run, None, now).unwrap()
}

#[test]
fn a_reminder_is_counted_once_however_many_passes_race_for_it() {
    let store = running();
    assert!(store.record_reminder("run-1", 0, NOW).unwrap());
    assert!(
        !store.record_reminder("run-1", 0, NOW).unwrap(),
        "the second pass lost the race"
    );
    assert!(store.record_reminder("run-1", 1, NOW + 1).unwrap());
    assert_eq!(
        text(
            &store.lock_connection().unwrap(),
            "SELECT reminder_count FROM runs"
        ),
        "2"
    );
    assert!(
        store.record_reminder("run-1", 2, NOW + 2).is_err(),
        "never past the limit the schema allows"
    );
}

#[test]
fn the_first_run_that_ends_unreported_continues_the_pursuit_quietly() {
    let store = running();
    let UnreportedOutcome::Continued { next_run_id } = settle(&store, "run-1", NOW) else {
        panic!()
    };
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(
            &connection,
            "SELECT phase||'|'||outcome||'|'||COALESCE(verdict,'none') FROM runs WHERE id='run-1'"
        ),
        "settled|succeeded|none"
    );
    assert_eq!(
        text(&connection, &format!("SELECT previous_run_id||'|'||thread_id||'|'||phase FROM runs WHERE id='{next_run_id}'")),
        "run-1|thread-1|queued"
    );
    assert_eq!(
        text(&connection, "SELECT COUNT(*) FROM notifications"),
        "0",
        "one stall tells nobody"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT kind FROM loop_run_events WHERE kind='no_report'"
        ),
        "no_report"
    );
}

#[test]
fn two_unreported_runs_in_a_row_stop_the_pursuit_and_tell_the_person() {
    let store = running();
    let UnreportedOutcome::Continued { next_run_id } = settle(&store, "run-1", NOW) else {
        panic!()
    };
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "UPDATE runs SET phase='running',thread_id='thread-1',parent_conversation_id='conv-1' WHERE id='{next_run_id}';
             UPDATE run_jobs SET state='succeeded' WHERE run_id='{next_run_id}';"
        ))
        .unwrap();
    assert_eq!(
        settle(&store, &next_run_id, NOW + 1),
        UnreportedOutcome::Paused {
            code: PauseCode::NoReport
        }
    );
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(
            &connection,
            &format!("SELECT pause_code FROM runs WHERE id='{next_run_id}'")
        ),
        "no_report"
    );
    assert_eq!(
        text(&connection, "SELECT kind FROM notifications"),
        "loops.run.failed"
    );
}

#[test]
fn the_first_run_of_a_resumed_pursuit_does_not_inherit_the_paused_runs_silence() {
    let store = running();
    store
        .pause_pursuit(
            "user-1",
            "run-1",
            PauseCode::NetworkUnavailable,
            &Default::default(),
            None,
            NOW,
        )
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE threads SET loop_id='loop-1' WHERE id='thread-1';")
        .unwrap();
    let crate::store::runs::LoopRunAdmission::Admitted(resumed) = store
        .resume_loop_pursuit("user-1", "loop-1", "pursuit-1", None, "r1", NOW + 1_000)
        .unwrap()
    else {
        panic!()
    };
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "UPDATE runs SET phase='running',parent_conversation_id='conv-1' WHERE id='{}';
             UPDATE run_jobs SET state='succeeded' WHERE run_id='{}';",
            resumed.id, resumed.id
        ))
        .unwrap();
    assert!(matches!(
        settle(&store, &resumed.id, NOW + 2_000),
        UnreportedOutcome::Continued { .. }
    ));
}

#[test]
fn child_work_defers_the_decision_and_a_reported_or_settled_run_is_left_alone() {
    let store = running();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,
               role_id,task,title,created_at_ms,parent_run_id) VALUES('q1','user-1','thread-1','conv-1','r','t','t',1,'run-1')",
            [],
        )
        .unwrap();
    assert!(matches!(
        settle(&store, "run-1", NOW),
        UnreportedOutcome::Outstanding(_)
    ));
    assert_eq!(
        text(&store.lock_connection().unwrap(), "SELECT phase FROM runs"),
        "running"
    );
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "DELETE FROM orchestration_queued_requests; UPDATE runs SET verdict='achieved';",
        )
        .unwrap();
    assert_eq!(
        settle(&store, "run-1", NOW),
        UnreportedOutcome::NotLive,
        "it reported after all"
    );
    assert_eq!(
        store
            .settle_unreported("user-2", "run-1", None, NOW)
            .unwrap(),
        UnreportedOutcome::NotLive
    );
}

#[test]
fn a_pursuit_with_no_time_left_pauses_instead_of_continuing() {
    let store = running();
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET pursuit_deadline_at_ms=?1", [NOW + 10_000])
        .unwrap();
    assert_eq!(
        settle(&store, "run-1", NOW),
        UnreportedOutcome::Paused {
            code: PauseCode::TimeLimit
        }
    );
}
