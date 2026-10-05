//! Supervised terminal-worker integration.

use std::sync::{Arc, Mutex};

use crate::execution_context::AppContext;
use crate::orchestration::delegation::{WorkerDelegationEnvironment, WorkerDelegationIssuer};
use crate::orchestration::events::notify_changed_with_sink;
use crate::orchestration::terminal::{spawn_terminal_watchdog, Supervisor};
use crate::reliability::ServiceError;
use crate::store::Store;
use crate::terminal_agents::TerminalAgentService;
use crate::SubscriberId;

use super::{
    spawn_pty, validate_thread_worktree, PtyLaunch, PtyManager, PtyObserver, DEFAULT_COLS,
    DEFAULT_ROWS,
};

struct WorkerPtyObserver {
    supervisor: Arc<Mutex<Supervisor>>,
    manager: Arc<PtyManager>,
    pty_id: String,
    events: Arc<dyn crate::event_sink::EventSink>,
    thread_id: String,
    delegation_issuer: Option<Arc<dyn WorkerDelegationIssuer>>,
    worker_id: String,
    generation: i64,
}

impl PtyObserver for WorkerPtyObserver {
    fn on_output(&mut self, output: &str, observed_at_ms: i64) {
        let result = match self.supervisor.lock() {
            Ok(mut supervisor) => supervisor.on_output(output, observed_at_ms),
            Err(poisoned) => poisoned.into_inner().on_output(output, observed_at_ms),
        };
        match result {
            Ok(true) => notify_changed_with_sink(self.events.as_ref(), &self.thread_id),
            Ok(false) => {}
            Err(_) => {
                if let Some(issuer) = &self.delegation_issuer {
                    issuer.revoke(&self.worker_id, self.generation);
                }
                // Runtime persistence is a safety boundary. A terminal whose
                // output can no longer be durably projected must not continue
                // mutating the shared worktree.
                self.manager.close_supervised(&self.pty_id);
                notify_changed_with_sink(self.events.as_ref(), &self.thread_id);
            }
        }
    }

    fn on_exit(&mut self, exit_code: Option<i32>, observed_at_ms: i64) {
        if let Some(issuer) = &self.delegation_issuer {
            issuer.revoke(&self.worker_id, self.generation);
        }
        let changed = match self.supervisor.lock() {
            Ok(mut supervisor) => supervisor.on_exit(exit_code, observed_at_ms),
            Err(poisoned) => poisoned.into_inner().on_exit(exit_code, observed_at_ms),
        };
        if changed {
            notify_changed_with_sink(self.events.as_ref(), &self.thread_id);
        }
    }
}

/// Launch one terminal worker as a supervised, owner-scoped PTY.
#[allow(clippy::too_many_arguments)]
pub fn spawn_supervised_worker(
    context: &AppContext,
    manager: &Arc<PtyManager>,
    store: Arc<Store>,
    agents: &TerminalAgentService,
    user_id: String,
    thread_id: String,
    pty_id: String,
    harness_id: String,
    prompt: Option<String>,
    worker_id: String,
    generation: i64,
    owner: SubscriberId,
    delegation: Option<WorkerDelegationEnvironment>,
    delegation_issuer: Option<Arc<dyn WorkerDelegationIssuer>>,
) -> Result<(), ServiceError> {
    let cwd = validate_thread_worktree(&user_id, &thread_id, None, &store)?;
    let launch = agents.resolve_launch(&store, &user_id, &harness_id, prompt.as_deref())?;
    let launch = match delegation {
        Some(delegation) => {
            PtyLaunch::agent_with_delegation(launch.program, launch.args, delegation)
        }
        None => PtyLaunch::agent(launch.program, launch.args),
    }
    .with_workspace_registration(&harness_id, &cwd);
    let supervisor = Arc::new(Mutex::new(Supervisor::with_started_at(
        store,
        worker_id.clone(),
        generation,
        harness_id,
        thread_id.clone(),
        context.clock().now_millis(),
    )));
    let observer_worker_id = worker_id.clone();
    let observer = WorkerPtyObserver {
        supervisor: supervisor.clone(),
        manager: manager.clone(),
        pty_id: pty_id.clone(),
        events: context.events(),
        thread_id: thread_id.clone(),
        delegation_issuer: delegation_issuer.clone(),
        worker_id: observer_worker_id,
        generation,
    };
    spawn_pty(
        context,
        owner,
        pty_id.clone(),
        thread_id.clone(),
        user_id,
        cwd,
        DEFAULT_COLS,
        DEFAULT_ROWS,
        launch,
        manager,
        Some(Box::new(observer)),
    )?;
    if supervisor
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .on_started(context.clock().now_millis())
        .is_err()
    {
        // A PTY exists at this point, so retire it before reporting launch
        // failure. An output observer that won the race already persisted its
        // own idempotent start event.
        manager.close_supervised(&pty_id);
        return Err(ServiceError::new(
            "terminal_runtime_unavailable",
            "The terminal worker could not be started.",
            true,
        ));
    }
    if let Err(error) = spawn_terminal_watchdog(
        manager.clone(),
        pty_id.clone(),
        supervisor,
        context.events(),
        thread_id,
        context.clock(),
        delegation_issuer,
        worker_id,
        generation,
    ) {
        manager.close_supervised(&pty_id);
        return Err(error);
    }
    Ok(())
}

#[cfg(all(test, not(target_os = "windows")))]
#[path = "worker/tests.rs"]
mod tests;
