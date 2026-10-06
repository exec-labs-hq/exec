//! When a report is refused or turned into a pause, and nothing else changes.

use super::pause_fixtures::{text, NOW};
use super::report_fixtures::{accepted, ready_fixture, report};
use super::report_types::{NextStep, ReportOutcome};
use crate::loops::verdict::Verdict;

#[test]
fn queued_child_work_refuses_the_report_and_changes_nothing() {
    let store = ready_fixture(Some("enabled"));
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,
               role_id,task,title,created_at_ms,parent_run_id) VALUES('q1','user-1','thread-1','conv-1','r','t','t',1,'run-1')",
            [],
        )
        .unwrap();
    match report(&store, Verdict::Achieved, "Done.", Some("body"), NOW) {
        ReportOutcome::Outstanding(outstanding) => assert_eq!(outstanding.queued, 1),
        other => panic!("{other:?}"),
    }
    let connection = store.lock_connection().unwrap();
    assert_eq!(text(&connection, "SELECT phase||'|'||COALESCE(verdict,'none')||'|'||COALESCE(children_closed_at_ms,'open') FROM runs"), "running|none|open");
    assert_eq!(
        text(&connection, "SELECT COUNT(*) FROM loop_run_reports"),
        "0"
    );
}

#[test]
fn an_unfinished_plan_turns_achieved_into_keep_working_without_settling() {
    let store = ready_fixture(Some("enabled"));
    let worktree = tempfile::tempdir().unwrap();
    let folder = worktree.path().join(".exec/plans/EXE-7-port-config");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("request.md"), "Port the config.\n").unwrap();
    std::fs::write(
        folder.join("plan.md"),
        "---\nexec: plan/v1\nid: EXE-7\nkind: feature\nstatus: building\ntitle: Port\nsummary: Move it.\nupdated: 2026-10-02T14:02:00Z\n---\n\n> Approved by human.\n\n## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [x] C1 One\n- [ ] C2 Two\n- [ ] C3 Three\n",
    )
    .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "UPDATE loops SET plan_policy='agent' WHERE id='loop-1';
             UPDATE threads SET worktree_path='{}' WHERE id='thread-1';
             INSERT INTO plan_sessions(conversation_id,user_id,repository_id,plan_folder,thread_id,created_at_ms)
               VALUES('conv-1','user-1','repo-1','EXE-7-port-config','thread-1',1);",
            worktree.path().display()
        ))
        .unwrap();
    match report(&store, Verdict::Achieved, "All done.", None, NOW) {
        ReportOutcome::PlanOpen { done, total } => assert_eq!((done, total), (1, 3)),
        other => panic!("{other:?}"),
    }
    assert_eq!(
        text(&store.lock_connection().unwrap(), "SELECT phase FROM runs"),
        "running"
    );
    std::fs::write(
        folder.join("plan.md"),
        std::fs::read_to_string(folder.join("plan.md"))
            .unwrap()
            .replace("status: building", "status: done")
            .replace("- [ ] C2", "- [x] C2")
            .replace("- [ ] C3", "- [x] C3"),
    )
    .unwrap();
    accepted(report(
        &store,
        Verdict::Achieved,
        "All done.",
        None,
        NOW + 1,
    ));
}

#[test]
fn a_summary_that_is_empty_or_too_long_is_invalid() {
    let store = ready_fixture(Some("enabled"));
    assert!(matches!(
        report(&store, Verdict::Achieved, "  ", None, NOW),
        ReportOutcome::Invalid(_)
    ));
    let long = "x".repeat(4_097);
    assert!(matches!(
        report(&store, Verdict::Achieved, &long, None, NOW),
        ReportOutcome::Invalid(_)
    ));
    let big = "y".repeat(65_537);
    assert!(matches!(
        report(&store, Verdict::Achieved, "ok", Some(&big), NOW),
        ReportOutcome::Invalid(_)
    ));
}

#[test]
fn the_hundredth_run_cannot_continue_and_pauses_instead() {
    let store = ready_fixture(Some("enabled"));
    {
        let connection = store.lock_connection().unwrap();
        for number in 2..=100 {
            connection
                .execute(
                    "INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                       thread_id,phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id)
                     VALUES(?1,'loop-1',1,'user-1','','repo-1',?2,'manual','thread-1','settled','succeeded','b',60,1,1,1,'pursuit-1')",
                    rusqlite::params![format!("old-{number}"), number],
                )
                .unwrap();
        }
    }
    let outcome = accepted(report(&store, Verdict::Continue, "More.", None, NOW));
    assert_eq!(outcome.next, NextStep::WaitForPerson);
    assert_eq!(
        text(
            &store.lock_connection().unwrap(),
            "SELECT pause_code FROM runs WHERE id='run-1'"
        ),
        "run_limit"
    );
}

#[test]
fn a_continue_with_under_a_minute_left_ends_as_timed_out() {
    let store = ready_fixture(Some("enabled"));
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET pursuit_deadline_at_ms=?1", [NOW + 30_000])
        .unwrap();
    let outcome = accepted(report(&store, Verdict::Continue, "More.", None, NOW));
    assert_eq!(outcome.next, NextStep::WaitForPerson);
    assert_eq!(
        text(
            &store.lock_connection().unwrap(),
            "SELECT pause_code FROM runs WHERE id='run-1'"
        ),
        "time_limit"
    );
}

#[test]
fn a_required_plan_that_is_missing_cannot_be_reported_achieved() {
    let store = ready_fixture(None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE loops SET plan_policy='agent'")
        .unwrap();
    let result = report(&store, Verdict::Achieved, "Done", None, NOW);
    assert!(
        !matches!(result, ReportOutcome::Accepted(_)),
        "missing plan was accepted: {result:?}"
    );
    assert_eq!(
        text(&store.lock_connection().unwrap(), "SELECT phase FROM runs"),
        "running"
    );
}

#[test]
fn an_existing_plan_is_required_even_when_the_agent_did_not_write_it() {
    let store = ready_fixture(None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE loops SET plan_ref='EXE-7-port-config'")
        .unwrap();
    let result = report(&store, Verdict::Achieved, "Done", None, NOW);
    assert!(
        !matches!(result, ReportOutcome::Accepted(_)),
        "missing attached plan was accepted: {result:?}"
    );
}
