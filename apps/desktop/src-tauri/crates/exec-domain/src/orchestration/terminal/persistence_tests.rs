use super::fixture::started_terminal_attempt;
use super::{Supervisor, TerminalWatchdogOutcome};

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
