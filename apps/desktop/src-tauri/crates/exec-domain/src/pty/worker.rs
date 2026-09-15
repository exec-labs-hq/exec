//! Supervised terminal-worker integration.

use std::sync::Arc;

use crate::execution_context::AppContext;
use crate::orchestration::delegation::{WorkerDelegationEnvironment, WorkerDelegationIssuer};
use crate::orchestration::events::notify_changed_with_sink;
use crate::orchestration::terminal::Supervisor;
use crate::reliability::ServiceError;
use crate::store::Store;
use crate::terminal_agents::TerminalAgentService;
use crate::SubscriberId;

use super::{
    spawn_pty, validate_thread_worktree, PtyLaunch, PtyManager, PtyObserver, DEFAULT_COLS,
    DEFAULT_ROWS,
};

struct WorkerPtyObserver {
    supervisor: Supervisor,
    events: Arc<dyn crate::event_sink::EventSink>,
    thread_id: String,
    delegation_issuer: Option<Arc<dyn WorkerDelegationIssuer>>,
    worker_id: String,
    generation: i64,
}

impl PtyObserver for WorkerPtyObserver {
    fn on_output(&mut self, output: &str, observed_at_ms: i64) {
        if self.supervisor.on_output(output, observed_at_ms) {
            notify_changed_with_sink(self.events.as_ref(), &self.thread_id);
        }
    }

    fn on_exit(&mut self, exit_code: Option<i32>, observed_at_ms: i64) {
        if let Some(issuer) = &self.delegation_issuer {
            issuer.revoke(&self.worker_id, self.generation);
        }
        if self.supervisor.on_exit(exit_code, observed_at_ms) {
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
    let observer_worker_id = worker_id.clone();
    let observer = WorkerPtyObserver {
        supervisor: Supervisor::new(store, worker_id, generation, harness_id),
        events: context.events(),
        thread_id: thread_id.clone(),
        delegation_issuer,
        worker_id: observer_worker_id,
        generation,
    };
    spawn_pty(
        context,
        owner,
        pty_id,
        thread_id,
        user_id,
        cwd,
        DEFAULT_COLS,
        DEFAULT_ROWS,
        match delegation {
            Some(delegation) => {
                PtyLaunch::agent_with_delegation(launch.program, launch.args, delegation)
            }
            None => PtyLaunch::agent(launch.program, launch.args),
        },
        manager,
        Some(Box::new(observer)),
    )
}
