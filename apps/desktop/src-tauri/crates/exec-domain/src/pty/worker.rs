//! Supervised terminal-worker integration.

use std::sync::{Arc, Mutex};

use crate::execution_context::AppContext;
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
    observer: Option<Arc<Mutex<Box<dyn PtyObserver>>>>,
}

impl PtyObserver for WorkerPtyObserver {
    fn on_output(&mut self, output: &str, observed_at_ms: i64) {
        if let Some(observer) = self.observer.as_ref() {
            observer
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .on_output(output, observed_at_ms);
        }
        let result = match self.supervisor.lock() {
            Ok(mut supervisor) => supervisor.on_output(output, observed_at_ms),
            Err(poisoned) => poisoned.into_inner().on_output(output, observed_at_ms),
        };
        match result {
            Ok(true) => notify_changed_with_sink(self.events.as_ref(), &self.thread_id),
            Ok(false) => {}
            Err(_) => {
                // Runtime persistence is a safety boundary. A terminal whose
                // output can no longer be durably projected must not continue
                // mutating the shared worktree.
                self.manager.close_supervised(&self.pty_id);
                notify_changed_with_sink(self.events.as_ref(), &self.thread_id);
            }
        }
    }

    fn on_exit(&mut self, exit_code: Option<i32>, observed_at_ms: i64) {
        if let Some(observer) = self.observer.as_ref() {
            let _ = self
                .supervisor
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .observe_exit(exit_code, observed_at_ms);
            observer
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .on_exit(exit_code, observed_at_ms);
            return;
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
) -> Result<(), ServiceError> {
    let parent_cwd = validate_thread_worktree(&user_id, &thread_id, None, &store)?;
    let now_ms = context.clock().now_millis();
    let (isolated_cwd, mcp_token, port_offset) = worker_launch_context(
        &store,
        &user_id,
        &thread_id,
        &worker_id,
        &harness_id,
        now_ms,
    );
    spawn_supervised_worker_with_context(
        context,
        manager,
        store,
        agents,
        user_id,
        thread_id,
        pty_id,
        harness_id,
        prompt,
        worker_id,
        generation,
        owner,
        WorkerLaunchContext {
            cwd: isolated_cwd.or(Some(parent_cwd)),
            mcp_token,
            port_offset,
            mutating: false,
        },
        None,
    )
}

/// Launch facts already bound and issued by the canonical orchestration engine.
pub struct WorkerLaunchContext {
    pub cwd: Option<std::path::PathBuf>,
    pub mcp_token: Option<String>,
    pub port_offset: Option<u16>,
    /// The worker may change files. See `PtyLaunch::with_edit_approval`.
    pub mutating: bool,
}

/// Reuse PTY supervision without replacing the engine's capability grant.
#[allow(clippy::too_many_arguments)]
pub fn spawn_supervised_worker_with_context(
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
    launch_context: WorkerLaunchContext,
    observer: Option<Box<dyn PtyObserver>>,
) -> Result<(), ServiceError> {
    let parent_cwd = validate_thread_worktree(&user_id, &thread_id, None, &store)?;
    let cwd = match launch_context.cwd {
        Some(path) if path.is_absolute() && path.is_dir() => path.canonicalize().map_err(|_| {
            ServiceError::new(
                "terminal_cwd_unavailable",
                "The terminal folder is unavailable.",
                true,
            )
        })?,
        Some(_) => {
            return Err(ServiceError::new(
                "terminal_cwd_unavailable",
                "The terminal folder is unavailable.",
                true,
            ))
        }
        None => parent_cwd,
    };
    let now_ms = context.clock().now_millis();
    let launch = agents.resolve_launch(&store, &user_id, &harness_id, prompt.as_deref())?;
    let launch = PtyLaunch::agent(launch.program, launch.args)
        .with_workspace_registration(&harness_id, &cwd)
        .with_edit_approval(&harness_id, launch_context.mutating)
        .with_worker_env(launch_context.mcp_token, launch_context.port_offset);
    let observer = observer.map(|observer| Arc::new(Mutex::new(observer)));
    let external_observer = observer.clone();
    let supervisor = Arc::new(Mutex::new(Supervisor::with_started_at(
        store,
        worker_id.clone(),
        generation,
        harness_id,
        thread_id.clone(),
        now_ms,
    )));
    let observer = WorkerPtyObserver {
        supervisor: supervisor.clone(),
        manager: manager.clone(),
        pty_id: pty_id.clone(),
        events: context.events(),
        thread_id: thread_id.clone(),
        observer,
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
        worker_id,
        external_observer,
    ) {
        manager.close_supervised(&pty_id);
        return Err(error);
    }
    Ok(())
}

fn worker_launch_context(
    store: &Store,
    user_id: &str,
    thread_id: &str,
    worker_id: &str,
    harness_id: &str,
    now_ms: i64,
) -> (Option<std::path::PathBuf>, Option<String>, Option<u16>) {
    let row: Option<(String, bool, Option<String>, Option<u16>)> =
        store.lock_connection().ok().and_then(|conn| {
            conn.query_row(
                "SELECT run_id, planner <> 0, child_worktree_path, port_offset
                 FROM orchestration_workers WHERE id = ?1",
                rusqlite::params![worker_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .ok()
        });
    let Some((run_id, planner, wt_path, port_offset)) = row else {
        return (None, None, None);
    };
    let isolated_cwd = wt_path
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_dir());
    let mcp_token = if crate::orchestration::eligibility::terminal_agent_tier(harness_id) == "tools"
    {
        let access = if planner {
            crate::orchestration::types::OrchestrationAccess::Delegate
        } else {
            crate::orchestration::types::OrchestrationAccess::Member
        };
        store
            .issue_conversation_capability(
                user_id,
                thread_id,
                worker_id,
                &crate::store::mcp_capabilities::CapabilityGrant {
                    run_id: Some(run_id),
                    orchestration: access,
                    deadline_at_ms: now_ms.saturating_add(12 * 60 * 60 * 1000),
                },
                now_ms,
            )
            .ok()
    } else {
        None
    };
    (isolated_cwd, mcp_token, port_offset)
}

#[cfg(all(test, not(target_os = "windows")))]
#[path = "worker/tests.rs"]
mod tests;
