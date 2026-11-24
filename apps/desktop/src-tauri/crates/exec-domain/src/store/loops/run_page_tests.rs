//! The Run page: the cause in plain words, the timeline, and whether the
//! person can resume, with the same refusal the button would meet.

use super::pause_fixtures::{fixture, NOW};
use super::report_fixtures::{accepted, ready_fixture, report};
use crate::loops::failure::{PauseCode, PauseFacts};
use crate::loops::verdict::Verdict;
use crate::store::Store;

fn paused(code: PauseCode, error: &str) -> Store {
    let store = fixture(Some("enabled"), None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE loops SET harness_id='codex'; UPDATE threads SET loop_id='loop-1' WHERE id='thread-1';")
        .unwrap();
    let facts = PauseFacts {
        error: Some(error.into()),
        ..PauseFacts::default()
    };
    store
        .pause_pursuit("user-1", "run-1", code, &facts, None, NOW)
        .unwrap();
    store
}

fn page(store: &Store) -> super::RunPage {
    store
        .loop_run_page("user-1", "loop-1", "run-1", NOW + 1_000)
        .unwrap()
        .unwrap()
}

#[test]
fn a_paused_run_explains_itself_and_can_be_resumed() {
    let store = paused(
        PauseCode::NetworkUnavailable,
        "could not resolve github.com",
    );
    let page = page(&store);
    let pause = page.pause.clone().unwrap();
    assert_eq!(pause.code, "network_unavailable");
    assert_eq!(pause.title, "Nightly paused: Git host unreachable");
    assert!(
        pause.issue.contains("github.com"),
        "the actual error is shown: {}",
        pause.issue
    );
    assert!(!pause.awaiting_input && pause.question.is_none());
    assert_eq!(page.run.number, 1);
    assert_eq!(
        page.workspace
            .as_ref()
            .map(|w| (w.thread_id.as_str(), w.archived)),
        Some(("thread-1", false))
    );
    assert_eq!(
        (
            page.resume.allowed,
            page.resume.refusal,
            page.resume.message_required
        ),
        (true, None, false)
    );
    assert_eq!(
        page.events.last().map(|event| event.kind.as_str()),
        Some("pause")
    );
    assert!(page.loop_info.schedule_paused);
    assert_eq!(page.loop_info.pause_source.as_deref(), Some("system"));
}

#[test]
fn a_question_from_the_agent_needs_an_answer_before_resuming() {
    let store = paused(PauseCode::Blocked, "Which registry?");
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET verdict='blocked',verdict_summary='Which registry?'",
            [],
        )
        .unwrap();
    let page = page(&store);
    let pause = page.pause.unwrap();
    assert!(pause.awaiting_input);
    assert_eq!(pause.question.as_deref(), Some("Which registry?"));
    assert!(page.resume.allowed && page.resume.message_required);
}

#[test]
fn every_refusal_is_the_one_the_button_would_meet() {
    let store = paused(PauseCode::Blocked, "q");
    let refusal = |store: &Store| page(store).resume.refusal;
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE threads SET state='archived' WHERE id='thread-1';")
        .unwrap();
    assert_eq!(refusal(&store), Some("workspace_removed"));
    store.lock_connection().unwrap().execute_batch("UPDATE threads SET state='active' WHERE id='thread-1'; UPDATE loops SET harness_id=NULL;").unwrap();
    assert_eq!(refusal(&store), Some("agent_not_chosen"));
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE loops SET harness_id='codex', archived_at_ms=1;")
        .unwrap();
    assert_eq!(refusal(&store), Some("loop_unavailable"));
}

#[test]
fn a_run_that_was_resumed_links_to_its_successor_and_cannot_be_resumed_again() {
    let store = paused(PauseCode::Blocked, "q");
    assert_eq!(history(&store)[0]["waitingOnPerson"], true);
    let admitted = store
        .resume_loop_pursuit(
            "user-1",
            "loop-1",
            "pursuit-1",
            Some("Use the first registry."),
            "r1",
            NOW + 1_000,
        )
        .unwrap();
    let crate::store::runs::LoopRunAdmission::Admitted(next) = admitted else {
        panic!("{admitted:?}")
    };
    let history = history(&store);
    assert_eq!(history[0]["id"], next.id);
    assert_eq!(history[0]["waitingOnPerson"], false);
    assert_eq!(history[1]["id"], "run-1");
    assert_eq!(history[1]["waitingOnPerson"], false);
    assert_eq!(history[1]["outcome"], "failed");

    let old = page(&store);
    assert_eq!(old.run.resumed_by.as_deref(), Some(next.id.as_str()));
    assert!(!old.resume.allowed);
    assert_eq!(
        old.resume.refusal,
        Some("loop_working"),
        "the new pursuit is live"
    );
}

fn history(store: &Store) -> serde_json::Value {
    let detail = store
        .loop_detail("user-1", "loop-1", None, 10)
        .unwrap()
        .unwrap();
    serde_json::to_value(detail.runs).unwrap()["items"].clone()
}

#[test]
fn a_time_limit_run_page_and_history_agree_that_a_pause_is_waiting() {
    let store = paused(PauseCode::TimeLimit, "");
    assert!(page(&store).pause.is_some());
    let history = history(&store);
    assert_eq!(history[0]["outcome"], "time_limit_exceeded");
    assert_eq!(history[0]["waitingOnPerson"], true);
}

#[test]
fn a_summary_only_report_is_projected_with_its_verdict_on_the_run_page() {
    let store = ready_fixture(Some("enabled"));
    accepted(report(&store, Verdict::Achieved, "CI is green.", None, NOW));
    let detail = page(&store);
    assert_eq!(detail.summary.as_deref(), Some("CI is green."));
    assert!(detail.report.is_none());
    assert_eq!(
        serde_json::to_value(detail).unwrap()["run"]["verdict"],
        "achieved"
    );
}

#[test]
fn a_working_or_achieved_run_has_no_pause_and_nothing_to_resume() {
    let store = fixture(Some("enabled"), None);
    let working = page(&store);
    assert!(working.pause.is_none() && !working.resume.allowed);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE runs SET phase='settled',outcome='succeeded',verdict='achieved'; INSERT INTO loop_run_reports(run_id,markdown,created_at_ms) VALUES('run-1','# Findings',1);")
        .unwrap();
    let done = page(&store);
    assert_eq!(done.report.as_deref(), Some("# Findings"));
    assert_eq!(done.resume.refusal, Some("not_paused"));
}

#[test]
fn only_the_owner_of_the_run_can_read_its_page() {
    let store = paused(PauseCode::Blocked, "q");
    assert!(store
        .loop_run_page("user-2", "loop-1", "run-1", NOW)
        .unwrap()
        .is_none());
    assert!(
        store
            .loop_run_page("user-1", "loop-2", "run-1", NOW)
            .unwrap()
            .is_none(),
        "the Run must belong to the named Loop"
    );
    assert!(store
        .loop_run_page("user-1", "loop-1", "nope", NOW)
        .unwrap()
        .is_none());
}

#[test]
fn the_timeline_is_oldest_first_and_bounded() {
    let store = paused(PauseCode::Blocked, "q");
    for number in 0..250 {
        store.lock_connection().unwrap().execute("INSERT INTO loop_run_events(run_id,seq,at_ms,kind,text) VALUES('run-1',?1,?2,'note','x')", [1_000 + number, NOW + number]).unwrap();
    }
    let events = page(&store).events;
    assert_eq!(events.len(), 200);
    assert!(events.windows(2).all(|pair| pair[0].at_ms <= pair[1].at_ms));
}
