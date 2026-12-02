//! The real settings, roles, and agent readiness behind the swarm tools.
//!
//! Reads are made for the audience of the Run behind the call, which is the person who owns the
//! Run. A settings read that fails closes the door for now, since delegating when a person may
//! have switched it off is the wrong error to make. Built-in roles survive a failed read, which
//! keeps delegation usable offline.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use exec_domain::cloud_api::orchestration as cloud;
use exec_domain::cloud_api::CloudGateway;
use exec_domain::orchestration::agent_views::{agent_views, normalize_terminal_candidates};
use exec_domain::orchestration::refusal::ServiceRefusal;
use exec_domain::orchestration::role_resolver::{EligibilityView, ModelView, RoleDirectory};
use exec_domain::orchestration::service::{DelegationSettings, DelegationSources};
use exec_domain::store::orchestration::{machine_active_workers_ceiling, Audience};
use exec_domain::store::Store;
use exec_domain::terminal_agents::TerminalAgentService;
use tokio::runtime::Handle;

use crate::dispatch::orchestration::support::builtin_roles_for;

/// The managed agents whose models are offered to an on-the-fly worker.
const MODEL_AGENTS: [&str; 12] = [
    "codex",
    "pi",
    "claude_code",
    "opencode",
    "copilot",
    "kimi_code",
    "grok_build",
    "antigravity_cli",
    "cursor",
    "muse_code",
    "hermes",
    "omp",
];

pub(crate) struct DaemonSources {
    store: Arc<Store>,
    cloud: Arc<dyn CloudGateway>,
    terminal_agents: Arc<TerminalAgentService>,
    runtime: Handle,
    host: Arc<super::runtime::DaemonRuntime>,
}

impl DaemonSources {
    pub(crate) fn new(
        store: Arc<Store>,
        cloud: Arc<dyn CloudGateway>,
        terminal_agents: Arc<TerminalAgentService>,
        runtime: Handle,
        host: Arc<super::runtime::DaemonRuntime>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            cloud,
            terminal_agents,
            runtime,
            host,
        })
    }
}

/// A fault of Exec's reading the person's data, which the agent can only retry.
fn unavailable<E>(_: E) -> ServiceRefusal {
    ServiceRefusal::new("transient")
}

impl DelegationSources for DaemonSources {
    fn settings(&self, _audience: &Audience) -> Result<DelegationSettings, ServiceRefusal> {
        let settings = self
            .runtime
            .block_on(cloud::get_settings(self.cloud.as_ref()))
            .map_err(unavailable)?;
        Ok(DelegationSettings {
            delegation_enabled: settings.delegation_enabled,
            rsi_swarm_enabled: settings.rsi_swarm_enabled,
            machine_running_ceiling: machine_active_workers_ceiling(),
        })
    }

    fn loaded_sessions(&self, audience: &Audience) -> Option<Vec<String>> {
        self.host.loaded_sessions(&audience.user_id)
    }

    fn directory(&self, audience: &Audience) -> Result<RoleDirectory, ServiceRefusal> {
        let mut builtin = builtin_roles_for(
            &self.runtime,
            self.cloud.as_ref(),
            &self.store,
            &audience.user_id,
        );
        normalize_terminal_candidates(&mut builtin);
        let mut roles = self
            .runtime
            .block_on(cloud::list_roles(self.cloud.as_ref()))
            .map_err(unavailable)?;
        normalize_terminal_candidates(&mut roles);
        let referenced: BTreeSet<&str> = roles
            .iter()
            .filter_map(|role| role.skill_id.as_deref())
            .collect();
        let skill_bodies = self
            .runtime
            .block_on(cloud::skill_bodies(
                self.cloud.as_ref(),
                &referenced,
                cloud::SkillReads::from_switch(),
            ))
            .map_err(unavailable)?;
        Ok(RoleDirectory {
            builtin,
            custom: roles,
            skill_bodies,
        })
    }

    fn eligibility(&self, audience: &Audience) -> Result<EligibilityView, ServiceRefusal> {
        let user = &audience.user_id;
        let enabled = self.store.enabled_harness_ids(user).map_err(unavailable)?;
        let mut models = BTreeMap::new();
        for agent in MODEL_AGENTS {
            let known = self
                .store
                .known_harness_models(user, agent)
                .map_err(unavailable)?;
            models.insert(
                agent.to_string(),
                known
                    .into_iter()
                    .map(|(id, _)| ModelView {
                        id,
                        efforts: Vec::new(),
                    })
                    .collect::<Vec<_>>(),
            );
        }
        let terminal = self
            .terminal_agents
            .catalog(&self.store, user)
            .map_err(unavailable)?;
        Ok(EligibilityView {
            agents: agent_views(&enabled, &models, &terminal.items),
        })
    }
}
