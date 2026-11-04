//! The daemon's side of stopping agents: the sweeper that tears sessions down.
//!
//! The stop sweeper already finishes every accepted stop, on a timer and after a
//! restart. This is the one place the swarm service reaches it, so a stop or a
//! promotion starts the teardown at once instead of waiting for the next tick.

use std::sync::{Arc, OnceLock};

use exec_domain::orchestration::events::{notify_changed_with_sink, notify_message_with_sink};
use exec_domain::orchestration::service::AgentRuntime;

use crate::dispatch::orchestration::lifecycle::pump_stop_operations;
use crate::orchestration_engine::OrchestrationEngine;
use crate::services::Services;

/// Bound after the daemon's services exist, since the service is built before them.
#[derive(Default)]
pub(crate) struct DaemonRuntime {
    services: OnceLock<Services>,
    engine: OnceLock<Arc<OrchestrationEngine>>,
}

impl DaemonRuntime {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub(crate) fn bind(&self, services: Services) {
        let engine = OrchestrationEngine::from_services(&services);
        let _ = self.engine.set(engine);
        // Bound once at boot. A second bind would mean two daemons in one process.
        let _ = self.services.set(services);
    }

    /// Conversations the live Host holds for this person, idle and parked included.
    /// `None` is unknown (Host starting, or services not bound yet): dispatch waits a tick.
    pub(crate) fn loaded_sessions(&self, user_id: &str) -> Option<Vec<String>> {
        self.services
            .get()?
            .harness
            .physical_session_ids(user_id)
            .ok()
    }
}

impl AgentRuntime for DaemonRuntime {
    fn sweep_stops(&self) {
        if let (Some(services), Some(engine)) =
            (self.services.get().cloned(), self.engine.get().cloned())
        {
            // The sweeper is slow work and the caller's tool call must return at once.
            std::thread::Builder::new()
                .name("exec-stop-now".into())
                .spawn(move || {
                    pump_stop_operations(&services);
                    let _ = engine.tick(services.now_ms());
                })
                .ok();
        }
    }

    fn settle_stops(&self) {
        if let (Some(services), Some(engine)) = (self.services.get(), self.engine.get()) {
            pump_stop_operations(services);
            let _ = engine.close_pass(services.now_ms());
        }
    }

    fn settle_workers(&self) {
        if let (Some(services), Some(engine)) = (self.services.get(), self.engine.get()) {
            let now = services.now_ms();
            if engine.settle_pass(now).unwrap_or(0) > 0 {
                let _ = engine.admit_pass(now);
            }
        }
    }

    fn wake_engine(&self) {
        if let (Some(services), Some(engine)) =
            (self.services.get().cloned(), self.engine.get().cloned())
        {
            std::thread::Builder::new()
                .name("exec-swarm-tick".into())
                .spawn(move || {
                    let _ = engine.tick(services.now_ms());
                })
                .ok();
        }
    }

    fn notify_changed(&self, run_id: &str) {
        if let Some(services) = self.services.get() {
            if let Ok(Some(thread_id)) = services.store.orchestration_run_thread_by_id(run_id) {
                notify_changed_with_sink(services.events.as_ref(), &thread_id);
            }
        }
    }

    fn notify_message(&self, run_id: &str) {
        if let Some(services) = self.services.get() {
            if let Ok(Some(thread_id)) = services.store.orchestration_run_thread_by_id(run_id) {
                notify_message_with_sink(services.events.as_ref(), &thread_id, run_id);
                notify_changed_with_sink(services.events.as_ref(), &thread_id);
            }
        }
    }
}
