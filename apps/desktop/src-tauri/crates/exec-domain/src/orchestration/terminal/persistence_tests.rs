use super::classifier::classify_prompt;
use super::fixture::{started_swarm_terminal_attempt, started_terminal_attempt};
use super::{Activity, PromptKind, Supervisor, TerminalWatchdogOutcome};
use crate::orchestration::message::{MessageKind, Outcome, ResultSource, SenderKind};
use crate::store::orchestration::read_inbox;

const NOW: i64 = 1_700_000_000_000;

#[test]
fn an_exited_pty_with_a_store_fault_is_fenced_then_reconciled_at_boot() {
    let (store, worker_id, user_id) = started_terminal_attempt();
    let mut supervisor = Supervisor::with_started_at(
        store.clone(),
        worker_id.clone(),
        1,
        "terminal:curated:codex".into(),
        "thread-1".into(),
        NOW,
    );
    supervisor.on_started(NOW).expect("runtime start persists");
    store
        .lock_connection()
        .expect("store lock")
        .execute_batch(
            "CREATE TRIGGER reject_terminal_settlement
               BEFORE UPDATE OF state ON orchestration_worker_attempts
               WHEN NEW.state != 'running'
               BEGIN SELECT RAISE(ABORT, 'injected terminal settlement fault'); END;",
        )
        .expect("fault injection");

    assert!(!supervisor.on_exit(Some(0), NOW + 1));
    assert_eq!(
        supervisor.watchdog_at(NOW + 2),
        TerminalWatchdogOutcome::AlreadySettled
    );
    assert_eq!(
        store
            .worker_scope(&user_id, &worker_id)
            .expect("worker scope")
            .expect("worker remains readable")
            .attempt_state,
        "running"
    );

    store
        .lock_connection()
        .expect("store lock")
        .execute_batch("DROP TRIGGER reject_terminal_settlement")
        .expect("remove fault injection");
    assert_eq!(
        store
            .reconcile_orchestration_on_startup(NOW + 3)
            .expect("startup reconciliation"),
        1
    );
    let run = store
        .thread_orchestration(&user_id, "thread-1", NOW + 3)
        .expect("orchestration read")
        .expect("terminal worker run");
    assert_eq!(run.workers[0].failure_code.as_deref(), Some("app_restart"));
}

#[test]
fn an_exit_before_the_post_spawn_start_still_emits_an_ordered_terminal_turn() {
    let (store, worker_id, user_id) = started_terminal_attempt();
    let mut supervisor = Supervisor::with_started_at(
        store.clone(),
        worker_id.clone(),
        1,
        "terminal:curated:codex".into(),
        "thread-1".into(),
        NOW,
    );

    assert!(supervisor.on_exit(Some(0), NOW + 1));
    let events = store
        .terminal_runtime_events(&user_id, &worker_id, 1)
        .expect("runtime event read");
    assert_eq!(
        events
            .iter()
            .map(|event| event.sequence)
            .collect::<Vec<_>>(),
        vec![1, 2]
    );
    assert_eq!(
        events[0].event.type_,
        crate::harness_host::protocol::HarnessRuntimeEventType::TurnStarted
    );
    assert_eq!(
        events[1].event.type_,
        crate::harness_host::protocol::HarnessRuntimeEventType::TurnAborted
    );
}

#[test]
fn terminal_waiting_input_becomes_a_system_question_to_the_parent() {
    let (store, _run_id, worker_id, _user_id) = started_swarm_terminal_attempt();
    let mut supervisor = Supervisor::with_started_at(
        store.clone(),
        worker_id.clone(),
        1,
        "terminal:curated:codex".into(),
        "thread-1".into(),
        NOW,
    );
    supervisor.on_started(NOW).expect("runtime start persists");
    let screen = "Allow command execution?\nDo you want to proceed? (y/n)";
    assert_eq!(
        classify_prompt("codex", screen),
        Some((Activity::WaitingInput, PromptKind::Permission))
    );
    assert!(supervisor
        .on_output(screen, NOW + 10)
        .expect("waiting_input transition persists"));

    let inbox = {
        let guard = store.lock_connection().expect("store lock");
        read_inbox(&guard, "root-worker", 0, 10, NOW + 10).expect("read parent inbox")
    };
    assert_eq!(inbox.entries.len(), 1);
    let question = &inbox.entries[0];
    assert_eq!(question.kind, MessageKind::Question);
    assert_eq!(question.from_kind, SenderKind::System);
    assert_eq!(question.from_path, "/root/tester");
    assert_eq!(question.to_path, "/root");
    assert_eq!(
        question.about_worker_id.as_deref(),
        Some(worker_id.as_str())
    );
}

#[test]
fn terminal_worker_settles_with_fallback_result_from_exit_and_screen_tail() {
    let (store, _run_id, worker_id, _user_id) = started_swarm_terminal_attempt();
    let mut supervisor = Supervisor::with_started_at(
        store.clone(),
        worker_id.clone(),
        1,
        "terminal:curated:codex".into(),
        "thread-1".into(),
        NOW,
    );
    supervisor.on_started(NOW).expect("runtime start persists");
    supervisor
        .on_output(
            "Running verification suite...\nAll 14 regression checks passed.\n",
            NOW + 5,
        )
        .expect("output persists");
    assert!(supervisor.on_exit(Some(0), NOW + 20));

    let inbox = {
        let guard = store.lock_connection().expect("store lock");
        read_inbox(&guard, "root-worker", 0, 10, NOW + 20).expect("read parent inbox")
    };
    let result_msg = inbox
        .entries
        .iter()
        .find(|m| m.kind == MessageKind::Result)
        .expect("fallback result message must be recorded for parent");
    assert_eq!(result_msg.from_kind, SenderKind::Agent);
    assert_eq!(result_msg.from_path, "/root/tester");
    assert_eq!(result_msg.outcome, Some(Outcome::Ok));
    assert_eq!(result_msg.result_source, Some(ResultSource::Fallback));
    assert!(result_msg.text.contains("All 14 regression checks passed."));
}
