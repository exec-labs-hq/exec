//! Required answers are enforced by the Store transaction, not the renderer.
use super::pause_fixtures::{fixture, text, NOW};
use crate::loops::failure::{PauseCode, PauseFacts};
use crate::store::runs::LoopRunAdmission;
use crate::store::Store;

fn paused(code: PauseCode) -> Store {
    let store = fixture(Some("enabled"), None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE loops SET harness_id='codex'; UPDATE threads SET loop_id='loop-1';")
        .unwrap();
    store
        .pause_pursuit("user-1", "run-1", code, &PauseFacts::default(), None, NOW)
        .unwrap();
    store
}

fn snapshot(store: &Store) -> Vec<String> {
    let db = store.lock_connection().unwrap();
    [
        "SELECT COUNT(*) FROM runs",
        "SELECT COUNT(*) FROM run_jobs",
        "SELECT COUNT(*) FROM loop_run_events",
        "SELECT COALESCE(acknowledged_at_ms,'none') FROM runs WHERE id='run-1'",
        "SELECT schedule_state||'|'||pause_source FROM loops",
        "SELECT COUNT(*) FROM notifications WHERE resolved_at_ms IS NOT NULL",
    ]
    .iter()
    .map(|query| text(&db, query))
    .collect()
}

#[test]
fn required_question_answers_cannot_be_omitted_or_blank() {
    for code in [PauseCode::Blocked, PauseCode::AgentWaitingForPerson] {
        for message in [None, Some(""), Some("  \t\n"), Some(" \u{2003} ")] {
            let store = paused(code);
            let before = snapshot(&store);
            let result = store.resume_loop_pursuit(
                "user-1",
                "loop-1",
                "pursuit-1",
                message,
                "resume-answer",
                NOW + 1000,
            );
            assert!(
                result.is_err(),
                "{code:?} {message:?} admitted without an answer"
            );
            assert_eq!(result.unwrap_err(), "Run input is not valid.");
            assert_eq!(
                snapshot(&store),
                before,
                "an invalid answer must not acknowledge or unpause"
            );
        }
    }
}

#[test]
fn non_question_pauses_preserve_optional_context() {
    for code in [PauseCode::TimeLimit, PauseCode::AgentSpawnFailed] {
        for message in [None, Some("  "), Some("Try this context")] {
            let store = paused(code);
            assert!(matches!(
                store
                    .resume_loop_pursuit(
                        "user-1",
                        "loop-1",
                        "pursuit-1",
                        message,
                        "resume-optional",
                        NOW + 1000
                    )
                    .unwrap(),
                LoopRunAdmission::Admitted(_)
            ));
        }
    }
}

#[test]
fn a_valid_required_answer_admits_once_and_preserves_the_accepted_receipt() {
    let store = paused(PauseCode::Blocked);
    let LoopRunAdmission::Admitted(run) = store
        .resume_loop_pursuit(
            "user-1",
            "loop-1",
            "pursuit-1",
            Some("  Use the owned registry.  "),
            "resume-valid",
            NOW + 1000,
        )
        .unwrap()
    else {
        panic!("answer must admit")
    };
    assert!(run
        .brief_snapshot
        .contains("The person says: Use the owned registry."));
    let replay = store
        .resume_loop_pursuit(
            "user-1",
            "loop-1",
            "pursuit-1",
            Some("  Use the owned registry.  "),
            "resume-valid",
            NOW + 1001,
        )
        .unwrap();
    assert!(matches!(replay,LoopRunAdmission::Existing(ref existing) if existing.id==run.id));
    assert_eq!(
        text(
            &store.lock_connection().unwrap(),
            "SELECT COUNT(*) FROM runs"
        ),
        "2"
    );
}
