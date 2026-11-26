//! Connect real PTY observations to the canonical engine lifecycle.
use super::{on_terminal_exit, on_terminal_output, TerminalLaunchRequest};
use exec_domain::orchestration::service::OrchestrationService;
use exec_domain::orchestration::terminal::ScreenTail;
use exec_domain::pty::PtyObserver;
use exec_domain::store::Store;
use std::sync::Arc;

pub(super) struct WorkerObserver {
    store: Arc<Store>,
    service: OrchestrationService,
    worker_id: String,
    generation: i64,
    agent_id: String,
    screen: ScreenTail,
    manager: Arc<exec_domain::pty::PtyManager>,
    pty_id: String,
}
impl WorkerObserver {
    pub(super) fn new(
        store: Arc<Store>,
        service: OrchestrationService,
        req: &TerminalLaunchRequest,
        manager: Arc<exec_domain::pty::PtyManager>,
    ) -> Self {
        Self {
            store,
            service,
            worker_id: req.worker_id.clone(),
            generation: req.generation,
            agent_id: req.agent_id.clone(),
            screen: ScreenTail::default(),
            manager,
            pty_id: req.pty_id.clone(),
        }
    }
}
impl PtyObserver for WorkerObserver {
    fn on_output(&mut self, text: &str, now: i64) {
        self.screen.push(text);
        if on_terminal_output(
            &self.store,
            &self.service,
            &self.worker_id,
            self.generation,
            &self.agent_id,
            self.screen.view(),
            now,
        )
        .is_err()
        {
            let _ = self.manager.close_supervised_confirmed(&self.pty_id);
        }
    }
    fn on_exit(&mut self, code: Option<i32>, now: i64) {
        if on_terminal_exit(
            &self.store,
            &self.service,
            &self.worker_id,
            self.generation,
            code,
            self.screen.view(),
            now,
        )
        .is_err()
        {
            tracing::warn!(target: "orchestration", "terminal exit persistence failed");
        }
    }
}
