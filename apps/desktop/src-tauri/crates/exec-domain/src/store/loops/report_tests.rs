//! What a Loop Run's report does when it is accepted: settle, continue, or wait.

use super::pause_fixtures::{text, NOW};
use super::report_fixtures::{accepted, ready_fixture, report};
use super::report_types::{NextStep, ReportOutcome};
use crate::loops::verdict::Verdict;
use crate::store::Store;

#[test]
fn achieved_settles_the_run_and_keeps_the_report() {
    let store = ready_fixture(Some("enabled"));
    let done = accepted(report(
        &store,
        Verdict::Achieved,
        "CI is green.",
        Some("# Done\nAll green."),
        NOW,
    ));
    assert_eq!((done.next, done.replay), (NextStep::Stop, false));
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(&connection, "SELECT phase||'|'||outcome||'|'||verdict||'|'||verdict_summary||'|'||verdict_at_ms FROM runs WHERE id='run-1'"),
        format!("settled|succeeded|achieved|CI is green.|{NOW}")
    );
    assert_eq!(
        text(&connection, "SELECT markdown FROM loop_run_reports"),
        "# Done\nAll green."
    );
    assert_eq!(
        text(&connection, "SELECT kind FROM notifications"),
        "loops.run.ready"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT children_closed_at_ms FROM runs WHERE id='run-1'"
        ),
        NOW.to_string()
    );
}

#[test]
fn achieving_a_goal_completes_a_loop_with_no_schedule_and_never_a_scheduled_one() {
    let unscheduled = ready_fixture(None);
    accepted(report(&unscheduled, Verdict::Achieved, "Done.", None, NOW));
    assert_eq!(
        text(
            &unscheduled.lock_connection().unwrap(),
            "SELECT completed_at_ms FROM loops"
        ),
        NOW.to_string()
    );
    let scheduled = ready_fixture(Some("enabled"));
    accepted(report(&scheduled, Verdict::Achieved, "Done.", None, NOW));
    let connection = scheduled.lock_connection().unwrap();
    assert_eq!(
        text(&connection, "SELECT completed_at_ms FROM loops"),
        "NULL"
    );
    assert_eq!(
        text(&connection, "SELECT schedule_state FROM loops"),
        "enabled",
        "a later occurrence is untouched"
    );
}

#[test]
fn continue_admits_the_next_run_of_the_same_pursuit_in_the_same_workspace() {
    let store = ready_fixture(Some("enabled"));
    let outcome = accepted(report(
        &store,
        Verdict::Continue,
        "Fixed lint. Tests next.",
        None,
        NOW,
    ));
    assert_eq!(outcome.next, NextStep::Stop);
    let next_id = outcome.run.continues_as.clone().expect("a next Run");
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(&connection, &format!("SELECT pursuit_id||'|'||previous_run_id||'|'||thread_id||'|'||phase||'|'||attempt_no||'|'||trigger FROM runs WHERE id='{next_id}'")),
        "pursuit-1|run-1|thread-1|queued|2|manual"
    );
    assert_eq!(
        text(
            &connection,
            &format!("SELECT state FROM run_jobs WHERE run_id='{next_id}'")
        ),
        "queued"
    );
    let spec = text(
        &connection,
        &format!("SELECT start_spec_json FROM runs WHERE id='{next_id}'"),
    );
    assert!(
        spec.contains(r#""threadId":"thread-1""#) && spec.contains("Fixed lint. Tests next."),
        "{spec}"
    );
    let parsed = crate::sessions::spec::AgentStartSpec::from_json(&spec).unwrap();
    assert!(
        parsed.planning_request.is_none(),
        "a later Run never makes a second plan"
    );
    assert_eq!(
        text(&connection, "SELECT COUNT(*) FROM notifications"),
        "0",
        "an intermediate Run tells nobody"
    );
}

#[test]
fn blocked_pauses_the_pursuit_and_waits_for_the_person() {
    let store = ready_fixture(Some("enabled"));
    let outcome = accepted(report(
        &store,
        Verdict::Blocked,
        "Which database should I use?",
        None,
        NOW,
    ));
    assert_eq!(outcome.next, NextStep::WaitForPerson);
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(
            &connection,
            "SELECT verdict||'|'||pause_code FROM runs WHERE id='run-1'"
        ),
        "blocked|blocked"
    );
    assert!(text(&connection, "SELECT pause_summary FROM runs")
        .contains("Which database should I use?"));
    assert_eq!(
        text(&connection, "SELECT kind FROM notifications"),
        "loops.run.blocked"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT schedule_state||'|'||pause_source FROM loops"
        ),
        "paused|system"
    );
}

#[test]
fn the_same_report_again_is_an_answer_and_a_different_one_is_refused() {
    let store = ready_fixture(Some("enabled"));
    accepted(report(&store, Verdict::Continue, "Next.", None, NOW));
    let replay = accepted(report(&store, Verdict::Continue, "Next.", None, NOW + 5));
    assert!(replay.replay);
    let count = |store: &Store| {
        text(
            &store.lock_connection().unwrap(),
            "SELECT COUNT(*) FROM runs",
        )
    };
    assert_eq!(count(&store), "2", "a replay never admits another Run");
    assert!(matches!(
        report(&store, Verdict::Achieved, "Done.", None, NOW + 6),
        ReportOutcome::AlreadyReported(Verdict::Continue)
    ));
}

#[test]
fn a_run_that_already_settled_without_a_report_cannot_report() {
    let store = ready_fixture(Some("enabled"));
    store
        .pause_pursuit(
            "user-1",
            "run-1",
            crate::loops::failure::PauseCode::TimeLimit,
            &Default::default(),
            None,
            NOW,
        )
        .unwrap();
    assert!(matches!(
        report(&store, Verdict::Achieved, "Done.", None, NOW + 1),
        ReportOutcome::NotLive
    ));
}

#[test]
fn continuing_a_pursuit_keeps_the_admitted_agent_and_goal_after_editing() {
    let store = ready_fixture(None);
    let spec = crate::sessions::spec::AgentStartSpec {
        repository_id: "repo-1".into(),
        workspace: crate::sessions::spec::Workspace::New {
            title: "Original".into(),
        },
        harness_id: "codex".into(),
        model_id: Some("original-model".into()),
        effort: Some("high".into()),
        prompt: "Your goal: original goal".into(),
        planning_request: None,
        requires: vec!["exec_mcp".into()],
        tags: vec![
            "loop:loop-1".into(),
            "run:run-1".into(),
            "plan-policy:none".into(),
            "archive-achieved:false".into(),
            "scheduled:false".into(),
        ],
        isolation: None,
    }
    .freeze()
    .unwrap();
    store.lock_connection().unwrap().execute(
        "UPDATE runs SET start_spec_json=?1,start_spec_sha256=?2,brief_snapshot='Original admitted goal'",
        rusqlite::params![spec.json, spec.sha256],
    ).unwrap();
    store.lock_connection().unwrap().execute_batch("UPDATE loops SET harness_id='claude_code',model_id='replacement',goal='Edited goal',plan_policy='agent'").unwrap();
    let next = accepted(report(
        &store,
        Verdict::Continue,
        "Continue original work",
        None,
        NOW,
    ))
    .run
    .continues_as
    .unwrap();
    let json: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT start_spec_json FROM runs WHERE id=?1",
            [&next],
            |row| row.get(0),
        )
        .unwrap();
    let spec = crate::sessions::spec::AgentStartSpec::from_json(&json).unwrap();
    assert_eq!(spec.harness_id, "codex");
    assert_eq!(spec.model_id.as_deref(), Some("original-model"));
    assert!(spec.prompt.contains("Original admitted goal"));
    assert!(!spec.prompt.contains("Edited goal"));
    assert!(spec.tags.contains(&"archive-achieved:false".into()));
}
