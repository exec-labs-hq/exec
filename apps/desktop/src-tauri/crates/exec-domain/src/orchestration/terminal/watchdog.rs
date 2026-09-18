use std::sync::{Arc, Mutex};

use crate::event_sink::EventSink;
use crate::execution_context::Clock;
use crate::harness_host::deadlines;
use crate::orchestration::delegation::WorkerDelegationIssuer;
use crate::orchestration::events::notify_changed_with_sink;
use crate::pty::PtyManager;
use crate::reliability::ServiceError;

use super::{Supervisor, TerminalWatchdogOutcome};

#[allow(clippy::too_many_arguments)]
pub(crate) fn spawn(
    manager: Arc<PtyManager>,
    pty_id: String,
    supervisor: Arc<Mutex<Supervisor>>,
    events: Arc<dyn EventSink>,
    thread_id: String,
    clock: Arc<dyn Clock>,
    delegation_issuer: Option<Arc<dyn WorkerDelegationIssuer>>,
    worker_id: String,
    generation: i64,
) -> Result<(), ServiceError> {
    std::thread::Builder::new()
        .name(format!("terminal-turn-watchdog-{worker_id}"))
        .spawn(move || loop {
            std::thread::sleep(deadlines::HARNESS_TURN_WATCHDOG_TICK);
            if !manager.is_live(&pty_id) {
                return;
            }
            let outcome = match supervisor.lock() {
                Ok(mut supervisor) => supervisor.watchdog_at(clock.now_millis()),
                Err(poisoned) => poisoned.into_inner().watchdog_at(clock.now_millis()),
            };
            match outcome {
                TerminalWatchdogOutcome::Pending => {}
                TerminalWatchdogOutcome::AlreadySettled => return,
                TerminalWatchdogOutcome::PromptReturned
                | TerminalWatchdogOutcome::IdleTimeout
                | TerminalWatchdogOutcome::CeilingTimeout
                | TerminalWatchdogOutcome::PersistenceFailed => {
                    if let Some(issuer) = &delegation_issuer {
                        issuer.revoke(&worker_id, generation);
                    }
                    // Every terminal watchdog outcome retires the process. A
                    // later reader exit is fenced by the supervisor/store.
                    manager.close_supervised(&pty_id);
                    notify_changed_with_sink(events.as_ref(), &thread_id);
                    return;
                }
            }
        })
        .map(|_| ())
        .map_err(|_| {
            ServiceError::new(
                "terminal_watchdog_unavailable",
                "The terminal worker could not be started.",
                true,
            )
        })
}

#[cfg(all(test, not(target_os = "windows")))]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use super::*;
    use crate::execution_context::{AppContext, PrincipalProvider, SystemClock, VerifiedPrincipal};
    use crate::orchestration::terminal::fixture::started_terminal_attempt;
    use crate::pty::{spawn_pty, PtyLaunch, DEFAULT_COLS, DEFAULT_ROWS};
    use crate::{NullEventSink, SubscriberId};

    struct NoPrincipal;

    impl PrincipalProvider for NoPrincipal {
        fn current_principal(&self) -> Option<VerifiedPrincipal> {
            None
        }
    }

    fn context() -> AppContext {
        AppContext::new(
            Arc::new(NoPrincipal),
            Arc::new(NullEventSink),
            Arc::new(SystemClock),
        )
    }

    fn spawn_live_pty(context: &AppContext, manager: &Arc<PtyManager>) {
        spawn_pty(
            context,
            SubscriberId::from_authorized_host_id("test-window".into()),
            "pty-1".into(),
            "thread-1".into(),
            "user-1".into(),
            PathBuf::from("/tmp"),
            DEFAULT_COLS,
            DEFAULT_ROWS,
            PtyLaunch::agent(
                PathBuf::from("/bin/sh"),
                vec!["-c".into(), "sleep 30".into()],
            ),
            manager,
            None,
        )
        .expect("PTY starts");
    }

    fn waits_until_pty_is_removed(manager: &PtyManager) {
        let deadline = Instant::now() + Duration::from_secs(7);
        while manager.is_live("pty-1") && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            !manager.is_live("pty-1"),
            "terminal watchdog left a live PTY after a terminal outcome"
        );
    }

    #[test]
    fn prompt_return_closes_the_pty_after_persisting_one_stopped_attempt() {
        let (store, worker_id, user_id) = started_terminal_attempt();
        let context = context();
        let manager = PtyManager::new();
        spawn_live_pty(&context, &manager);
        let now = context.clock().now_millis();
        let supervisor = Arc::new(Mutex::new(Supervisor::with_started_at(
            store.clone(),
            worker_id.clone(),
            1,
            "terminal:curated:codex".into(),
            "thread-1".into(),
            now,
        )));
        assert!(supervisor
            .lock()
            .expect("supervisor lock")
            .on_output("› \n gpt-5-codex · ~/repo", now)
            .expect("runtime output persists"));

        spawn(
            manager.clone(),
            "pty-1".into(),
            supervisor,
            context.events(),
            "thread-1".into(),
            context.clock(),
            None,
            worker_id.clone(),
            1,
        )
        .expect("watchdog starts");

        waits_until_pty_is_removed(&manager);
        let scope = store
            .worker_scope(&user_id, &worker_id)
            .expect("worker scope")
            .expect("worker remains readable");
        assert_eq!(scope.attempt_state, "stopped");
        assert_eq!(
            store
                .thread_orchestration(&user_id, "thread-1", now)
                .expect("orchestration read")
                .expect("terminal worker run")
                .workers[0]
                .failure_code
                .as_deref(),
            Some("terminal_prompt_returned")
        );
    }

    #[test]
    fn a_persistence_fault_closes_the_live_pty_instead_of_retrying_forever() {
        let (store, worker_id, _) = started_terminal_attempt();
        let context = context();
        let manager = PtyManager::new();
        spawn_live_pty(&context, &manager);
        let now = context.clock().now_millis();
        let supervisor = Arc::new(Mutex::new(Supervisor::with_started_at(
            store.clone(),
            worker_id.clone(),
            1,
            "terminal:curated:codex".into(),
            "thread-1".into(),
            now,
        )));
        assert!(supervisor
            .lock()
            .expect("supervisor lock")
            .on_output("› \n gpt-5-codex · ~/repo", now)
            .expect("runtime output persists"));
        store
            .lock_connection()
            .expect("store lock")
            .execute_batch("DROP TABLE orchestration_worker_attempts")
            .expect("fault injection");

        spawn(
            manager.clone(),
            "pty-1".into(),
            supervisor,
            context.events(),
            "thread-1".into(),
            context.clock(),
            None,
            worker_id,
            1,
        )
        .expect("watchdog starts");

        waits_until_pty_is_removed(&manager);
    }
}
