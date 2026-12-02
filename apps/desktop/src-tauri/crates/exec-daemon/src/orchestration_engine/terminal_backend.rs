//! Production terminal process and input effects.
use super::super::executor_select::ExecutorError;
use super::{
    format_composer_input, production_observer, validate_terminal_opening, TerminalExecutor,
    TerminalLaunchRequest,
};
use exec_domain::execution_context::{AppContext, PrincipalProvider, VerifiedPrincipal};
use exec_domain::orchestration::service::OrchestrationService;
use exec_domain::pty::{spawn_supervised_worker_with_context, PtyManager, WorkerLaunchContext};
use exec_domain::store::Store;
use exec_domain::terminal_agents::TerminalAgentService;
use exec_domain::SubscriberId;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

/// Production PTY-backed terminal executor.
pub struct PtyTerminalExecutor {
    ptys: Arc<PtyManager>,
    context: Arc<AppContext>,
    store: Arc<Store>,
    agents: Arc<TerminalAgentService>,
    service: OrchestrationService,
    terminated: Mutex<HashSet<String>>,
}

impl PtyTerminalExecutor {
    pub fn from_services(services: &crate::services::Services) -> Arc<Self> {
        services.ptys.set_home_root(services.home_root.clone());
        let context = Arc::new(AppContext::new(
            Arc::new(TerminalPrincipal(services.session.clone())),
            services.events.clone(),
            services.clock.clone(),
        ));
        Self::new(
            services.ptys.clone(),
            context,
            services.store.clone(),
            services.terminal_agents.clone(),
            services.swarm.clone(),
        )
    }

    pub fn new(
        ptys: Arc<PtyManager>,
        context: Arc<AppContext>,
        store: Arc<Store>,
        agents: Arc<TerminalAgentService>,
        service: OrchestrationService,
    ) -> Arc<Self> {
        Arc::new(Self {
            ptys,
            context,
            store,
            agents,
            service,
            terminated: Mutex::new(HashSet::new()),
        })
    }
}

impl TerminalExecutor for PtyTerminalExecutor {
    fn spawn_terminal(
        &self,
        req: &TerminalLaunchRequest,
        _now_ms: i64,
    ) -> Result<(), ExecutorError> {
        let prompt = validate_terminal_opening(&req.prompt)?;
        spawn_supervised_worker_with_context(
            &self.context,
            &self.ptys,
            self.store.clone(),
            &self.agents,
            req.user_id.clone(),
            req.thread_id.clone(),
            req.pty_id.clone(),
            if req.agent_id.starts_with("terminal:") {
                req.agent_id.clone()
            } else {
                format!("terminal:curated:{}", req.agent_id)
            },
            Some(prompt),
            req.worker_id.clone(),
            req.generation,
            supervised_owner(),
            WorkerLaunchContext {
                cwd: req.cwd.as_ref().map(std::path::PathBuf::from),
                mcp_token: req.mcp_token.clone(),
                port_offset: req.port_offset,
                mutating: req.mutating,
            },
            Some(Box::new(production_observer::WorkerObserver::new(
                self.store.clone(),
                self.service.clone(),
                req,
                self.ptys.clone(),
            ))),
        )
        .map_err(|error| match error.code.as_str() {
            "terminal_runtime_unavailable" | "terminal_watchdog_unavailable" => {
                ExecutorError::non_retryable("terminal_launch_failed", error.message)
            }
            _ => ExecutorError::pre_start("terminal_launch_failed", error.message),
        })
    }

    fn write_composer_input(
        &self,
        pty_id: &str,
        rendered_envelope: &str,
    ) -> Result<String, ExecutorError> {
        let payload = format_composer_input(rendered_envelope);
        exec_domain::pty::operations::input::write(
            supervised_owner(),
            pty_id.into(),
            payload.clone(),
            &self.ptys,
        )
        .map_err(|error| ExecutorError::non_retryable("terminal_write_failed", error.message))?;
        Ok(payload)
    }

    fn is_quiescent(&self, pty_id: &str) -> Result<bool, ExecutorError> {
        Ok(!self.ptys.is_live(pty_id))
    }

    fn terminate_process_group(&self, pty_id: &str) -> Result<bool, ExecutorError> {
        let mut guard = self
            .terminated
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.contains(pty_id) {
            return Ok(false);
        }
        self.ptys
            .close_supervised_confirmed(pty_id)
            .map_err(|error| ExecutorError::non_retryable("terminal_stop_failed", error.message))?;
        guard.insert(pty_id.to_string());
        Ok(true)
    }
}

struct TerminalPrincipal(Arc<crate::capabilities::SessionAuthority>);

impl PrincipalProvider for TerminalPrincipal {
    fn current_principal(&self) -> Option<VerifiedPrincipal> {
        self.0.principal()
    }
}

fn supervised_owner() -> SubscriberId {
    SubscriberId::from_authorized_host_id("orchestration-engine".into())
}
