//! Resuming a paused pursuit: a new pursuit in the same work tree, started only
//! when a person asks, and refused whenever going on would be wrong.

use super::pause_fixtures::{fixture, text, NOW};
use crate::loops::failure::{PauseCode, PauseFacts};
use crate::store::runs::{LoopRunAdmission, LoopRunSkipReason};
use crate::store::Store;

fn paused(code: PauseCode, schedule: Option<&str>, pause_source: Option<&str>) -> Store {
    let store = fixture(schedule, pause_source);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE loops SET harness_id='codex';")
        .unwrap();
    let facts = PauseFacts {
        error: Some("Which registry?".into()),
        ..PauseFacts::default()
    };
    store
        .pause_pursuit("user-1", "run-1", code, &facts, None, NOW)
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE threads SET loop_id='loop-1' WHERE id='thread-1';")
        .unwrap();
    store
}

fn resume(store: &Store, request: &str, message: Option<&str>, now: i64) -> LoopRunAdmission {
    store
        .resume_loop_pursuit("user-1", "loop-1", "pursuit-1", message, request, now)
        .unwrap()
}

fn admitted(outcome: LoopRunAdmission) -> crate::store::runs::RunRecord {
    match outcome {
        LoopRunAdmission::Admitted(run) => run,
        other => panic!("not admitted: {other:?}"),
    }
}

#[test]
fn a_resumed_pursuit_is_new_in_the_same_work_tree_and_carries_the_answer() {
    let store = paused(PauseCode::Blocked, Some("enabled"), None);
    let run = admitted(resume(
        &store,
        "r1",
        Some("Use the first one."),
        NOW + 1_000,
    ));
    let connection = store.lock_connection().unwrap();
    let row = |columns: &str| {
        text(
            &connection,
            &format!("SELECT {columns} FROM runs WHERE id='{}'", run.id),
        )
    };
    assert_eq!(
        row("pursuit_id=id"),
        "1",
        "a fresh pursuit with a fresh budget"
    );
    assert_eq!(
        row("resumes_pursuit_id||'|'||previous_run_id||'|'||thread_id||'|'||phase"),
        "pursuit-1|run-1|thread-1|queued"
    );
    assert_eq!(row("attempt_no"), "2");
    let spec = crate::sessions::spec::AgentStartSpec::from_json(&row("start_spec_json")).unwrap();
    assert_eq!(
        spec.workspace,
        crate::sessions::spec::Workspace::Existing {
            thread_id: "thread-1".into()
        }
    );
    assert!(
        spec.planning_request.is_none(),
        "the plan already exists in that work tree"
    );
    assert!(
        spec.prompt.contains("Which registry?")
            && spec.prompt.contains("The person says: Use the first one."),
        "{}",
        spec.prompt
    );
    assert_eq!(
        row("pursuit_deadline_at_ms"),
        (NOW + 1_000 + 3_600_000).to_string(),
        "a fresh budget counted from now"
    );
}

#[test]
fn resuming_clears_the_pause_the_pursuit_set_and_acknowledges_the_old_run() {
    let store = paused(PauseCode::Blocked, Some("enabled"), None);
    admitted(resume(
        &store,
        "r1",
        Some("Use the first registry."),
        NOW + 1_000,
    ));
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(
            &connection,
            "SELECT schedule_state||'|'||COALESCE(pause_source,'none') FROM loops"
        ),
        "enabled|none"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT acknowledged_at_ms FROM runs WHERE id='run-1'"
        ),
        (NOW + 1_000).to_string()
    );
}

#[test]
fn a_pause_the_person_chose_survives_a_resume() {
    let store = paused(PauseCode::Blocked, Some("paused"), Some("user"));
    admitted(resume(
        &store,
        "r1",
        Some("Use the first registry."),
        NOW + 1_000,
    ));
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(
            &connection,
            "SELECT schedule_state||'|'||pause_source FROM loops"
        ),
        "paused|user"
    );
}

#[test]
fn the_same_request_twice_is_one_pursuit() {
    let store = paused(PauseCode::Blocked, Some("enabled"), None);
    let first = admitted(resume(&store, "r1", Some("A"), NOW + 1_000));
    match resume(&store, "r1", Some("A"), NOW + 2_000) {
        LoopRunAdmission::Existing(run) => assert_eq!(run.id, first.id),
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_pursuit_that_is_not_paused_or_already_resumed_is_refused() {
    let store = fixture(Some("enabled"), None);
    store.lock_connection().unwrap().execute_batch("UPDATE loops SET harness_id='codex'; UPDATE runs SET phase='settled',outcome='succeeded',verdict='achieved';").unwrap();
    assert!(
        matches!(
            resume(&store, "r1", None, NOW),
            LoopRunAdmission::Skipped(LoopRunSkipReason::NotPaused)
        ),
        "an achieved pursuit has nothing to resume"
    );
    let paused_store = paused(PauseCode::Blocked, Some("enabled"), None);
    admitted(resume(
        &paused_store,
        "r1",
        Some("Use the first registry."),
        NOW + 1_000,
    ));
    paused_store.lock_connection().unwrap().execute_batch("UPDATE runs SET phase='settled',outcome='failed',pause_code='blocked' WHERE id<>'run-1';").unwrap();
    assert!(
        matches!(
            resume(&paused_store, "r2", None, NOW + 2_000),
            LoopRunAdmission::Skipped(LoopRunSkipReason::NotPaused)
        ),
        "resumed once already"
    );
}

#[test]
fn a_live_pursuit_is_returned_instead_of_a_second_one() {
    let store = paused(PauseCode::Blocked, Some("enabled"), None);
    let first = admitted(resume(
        &store,
        "r1",
        Some("Use the first registry."),
        NOW + 1_000,
    ));
    match resume(&store, "r2", None, NOW + 2_000) {
        LoopRunAdmission::Existing(run) => assert_eq!(run.id, first.id),
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_removed_work_tree_cannot_be_resumed_into() {
    let store = paused(PauseCode::Blocked, Some("enabled"), None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE threads SET state='archived' WHERE id='thread-1';")
        .unwrap();
    assert!(matches!(
        resume(&store, "r1", None, NOW + 1_000),
        LoopRunAdmission::Skipped(LoopRunSkipReason::WorkspaceRemoved)
    ));
}

#[test]
fn a_pursuit_that_never_got_a_work_tree_resumes_into_a_fresh_one() {
    let store = paused(PauseCode::NetworkUnavailable, Some("enabled"), None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE runs SET thread_id=NULL;")
        .unwrap();
    let run = admitted(resume(&store, "r1", None, NOW + 1_000));
    let spec = crate::sessions::spec::AgentStartSpec::from_json(&text(
        &store.lock_connection().unwrap(),
        &format!("SELECT start_spec_json FROM runs WHERE id='{}'", run.id),
    ))
    .unwrap();
    assert!(matches!(
        spec.workspace,
        crate::sessions::spec::Workspace::New { .. }
    ));
}

#[test]
fn a_loop_with_no_agent_or_too_close_to_its_next_time_is_refused_and_an_oversized_answer_is_invalid(
) {
    let store = paused(PauseCode::Blocked, Some("enabled"), None);
    assert!(store
        .resume_loop_pursuit(
            "user-1",
            "loop-1",
            "pursuit-1",
            Some(&"x".repeat(4_097)),
            "r1",
            NOW
        )
        .is_err());
    assert!(store
        .resume_loop_pursuit("user-1", "loop-1", "pursuit-1", None, "", NOW)
        .is_err());
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE loops SET harness_id=NULL;")
        .unwrap();
    assert!(matches!(
        resume(&store, "r2", None, NOW),
        LoopRunAdmission::Skipped(LoopRunSkipReason::AgentNotChosen)
    ));
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE loops SET harness_id='codex', time_limit_seconds=3600;")
        .unwrap();
    // The fixture schedule runs daily at 07:00 UTC. Five minutes before it, there is no room.
    let seven = NOW - (NOW % 86_400_000) + 7 * 3_600_000 + 86_400_000;
    assert!(matches!(
        resume(&store, "r3", None, seven - 5 * 60_000),
        LoopRunAdmission::Skipped(LoopRunSkipReason::TooCloseToNextTime)
    ));
}

#[test]
fn another_persons_pursuit_is_not_found() {
    let store = paused(PauseCode::Blocked, Some("enabled"), None);
    assert!(store
        .resume_loop_pursuit("user-2", "loop-1", "pursuit-1", None, "r1", NOW)
        .is_err());
}
