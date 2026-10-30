use super::fixture::started_terminal_attempt;
use super::{Supervisor, TerminalWatchdogOutcome};
use crate::harness_host::deadlines;

#[test]
fn watchdog_observation_does_not_settle_before_process_stop() {
    let (store, worker, user) = started_terminal_attempt();
    let mut supervisor = Supervisor::with_started_at(
        store.clone(),
        worker.clone(),
        1,
        "terminal:curated:codex".into(),
        "thread-1".into(),
        1,
    );
    supervisor
        .on_output("› \n gpt-5-codex · ~/repo", 1)
        .unwrap();
    assert_eq!(
        supervisor.watchdog_due_at(1 + deadlines::HARNESS_TURN_WATCHDOG_TICK.as_millis() as i64),
        TerminalWatchdogOutcome::PromptReturned
    );
    assert_eq!(
        store
            .worker_scope(&user, &worker)
            .unwrap()
            .unwrap()
            .attempt_state,
        "running",
        "the watchdog only observes; confirmed native stop owns settlement"
    );
}
