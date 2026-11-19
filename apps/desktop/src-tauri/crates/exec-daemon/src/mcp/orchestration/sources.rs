//! The real settings, roles, and agent readiness behind the swarm tools.
//!
//! Reads are made for the audience of the Run behind the call. A chat's Run starts with no
//! organization, so the first read pins the signed-in person's to it, but only for that same
//! person; after that the Run keeps it, whoever is signed in later. A settings read that fails closes the door for now,
//! since delegating when a person may have switched it off is the wrong error to
//! make. Built-in roles survive a failed read, which keeps delegation usable offline.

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
use exec_domain::VerifiedPrincipal;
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
    session: Arc<crate::capabilities::SessionAuthority>,
    host: Arc<super::runtime::DaemonRuntime>,
}

impl DaemonSources {
    pub(crate) fn new(
        store: Arc<Store>,
        cloud: Arc<dyn CloudGateway>,
        terminal_agents: Arc<TerminalAgentService>,
        runtime: Handle,
        session: Arc<crate::capabilities::SessionAuthority>,
        host: Arc<super::runtime::DaemonRuntime>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            cloud,
            terminal_agents,
            runtime,
            session,
            host,
        })
    }

    fn organization(&self, audience: &Audience) -> Option<String> {
        let organization = resolve_organization(audience, self.session.principal().as_ref())?;
        if audience.organization_id.is_empty() {
            // Best effort: a failed write only means the next read resolves it again.
            let _ = self
                .store
                .orchestration_stamp_run_organization(&audience.run_id, &organization);
        }
        Some(organization)
    }
}

/// The organization whose settings and roles govern a Run: the one it already has, or else the
/// signed-in person's when that person owns the Run. Never another person's.
fn resolve_organization(
    audience: &Audience,
    principal: Option<&VerifiedPrincipal>,
) -> Option<String> {
    if !audience.organization_id.is_empty() {
        return Some(audience.organization_id.clone());
    }
    principal
        .filter(|principal| principal.user_id == audience.user_id)
        .and_then(|principal| principal.organization_id.clone())
        .filter(|id| !id.is_empty())
}

/// A fault of Exec's reading the person's data, which the agent can only retry.
fn unavailable<E>(_: E) -> ServiceRefusal {
    ServiceRefusal::new("transient")
}

impl DelegationSources for DaemonSources {
    fn settings(&self, audience: &Audience) -> Result<DelegationSettings, ServiceRefusal> {
        let (delegation_enabled, rsi_swarm_enabled) = match self.organization(audience).as_deref() {
            // Outside an organization nothing can have switched delegation off.
            None => (true, true),
            Some(organization) => {
                let settings = self
                    .runtime
                    .block_on(cloud::get_settings(self.cloud.as_ref(), organization))
                    .map_err(unavailable)?;
                (settings.delegation_enabled, settings.rsi_swarm_enabled)
            }
        };
        Ok(DelegationSettings {
            delegation_enabled,
            rsi_swarm_enabled,
            machine_running_ceiling: machine_active_workers_ceiling(),
        })
    }

    fn loaded_sessions(&self, audience: &Audience) -> Option<Vec<String>> {
        self.host.loaded_sessions(&audience.user_id)
    }

    fn directory(&self, audience: &Audience) -> Result<RoleDirectory, ServiceRefusal> {
        let organization = self.organization(audience);
        let mut builtin =
            builtin_roles_for(&self.runtime, self.cloud.as_ref(), organization.as_deref());
        normalize_terminal_candidates(&mut builtin);
        let Some(organization) = organization.as_deref() else {
            return Ok(RoleDirectory {
                builtin,
                ..RoleDirectory::default()
            });
        };
        let mut roles = self
            .runtime
            .block_on(cloud::list_roles(self.cloud.as_ref(), organization))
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
                organization,
                &referenced,
                cloud::SkillReads::from_switch(),
            ))
            .map_err(unavailable)?;
        Ok(RoleDirectory {
            builtin,
            organization: roles,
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

#[cfg(test)]
mod organization_tests {
    use super::*;

    fn audience(organization: &str) -> Audience {
        Audience {
            run_id: "run-1".into(),
            user_id: "user-1".into(),
            organization_id: organization.into(),
            swarm_off: false,
        }
    }

    fn principal(user: &str, organization: Option<&str>) -> VerifiedPrincipal {
        VerifiedPrincipal {
            user_id: user.into(),
            organization_id: organization.map(Into::into),
            organization_role: None,
        }
    }

    #[test]
    fn an_empty_chat_run_takes_the_signed_in_owners_organization() {
        let owner = principal("user-1", Some("org-a"));
        assert_eq!(
            resolve_organization(&audience(""), Some(&owner)).as_deref(),
            Some("org-a")
        );
    }

    #[test]
    fn another_persons_organization_is_never_used() {
        let other = principal("user-2", Some("org-b"));
        assert_eq!(resolve_organization(&audience(""), Some(&other)), None);
        assert_eq!(resolve_organization(&audience(""), None), None);
    }

    #[test]
    fn a_run_keeps_the_organization_it_has() {
        let moved = principal("user-1", Some("org-b"));
        assert_eq!(
            resolve_organization(&audience("org-a"), Some(&moved)).as_deref(),
            Some("org-a")
        );
    }

    #[test]
    fn no_workspace_means_no_organization() {
        let solo = principal("user-1", None);
        assert_eq!(resolve_organization(&audience(""), Some(&solo)), None);
    }
}
