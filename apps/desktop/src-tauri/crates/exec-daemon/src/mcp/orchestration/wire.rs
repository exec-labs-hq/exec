//! Registering the swarm tools with the hub, and the late binding that closes the boot cycle.

use std::sync::Arc;

use exec_domain::cloud_api::CloudGateway;
use exec_domain::orchestration::service::{OrchestrationService, Ports};
use exec_domain::orchestration::worktree_port::RsiWorktrees;
use exec_domain::store::Store;
use exec_domain::terminal_agents::TerminalAgentService;
use exec_domain::SystemClock;
use exec_mcp_hub::Registry;
use tokio::runtime::Handle;

use super::runtime::DaemonRuntime;
use super::sources::DaemonSources;
use super::OrchestrationProvider;

/// What boot needs to finish wiring once the daemon's services exist.
pub(crate) struct Wiring {
    pub service: OrchestrationService,
    runtime: Arc<DaemonRuntime>,
}

impl Wiring {
    /// Let stops reach the daemon's sweeper. Called once, after `Services` is built.
    pub(crate) fn bind(&self, services: crate::services::Services) {
        self.runtime.bind(services);
    }
}

/// Build the swarm service over the real settings, sweeper, and worktrees, and register its tools.
pub(crate) fn register(
    registry: &Registry,
    store: Arc<Store>,
    cloud: Arc<dyn CloudGateway>,
    terminal_agents: Arc<TerminalAgentService>,
    runtime: Handle,
    clock: Arc<SystemClock>,
    session: Arc<crate::capabilities::SessionAuthority>,
) -> Result<Wiring, String> {
    let daemon_runtime = DaemonRuntime::new();
    let service = OrchestrationService::new(
        store.clone(),
        Ports {
            sources: DaemonSources::new(
                store.clone(),
                cloud,
                terminal_agents,
                runtime.clone(),
                session,
                daemon_runtime.clone(),
            ),
            runtime: daemon_runtime.clone(),
            worktrees: Arc::new(RsiWorktrees::new(runtime)),
        },
    );
    registry.register(OrchestrationProvider::with_external_store(
        service.clone(),
        clock,
        store,
    ))?;
    Ok(Wiring {
        service,
        runtime: daemon_runtime,
    })
}
