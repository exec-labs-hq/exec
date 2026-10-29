//! `orchestration_catalog`: which roles and agents a lead can delegate to right now.

use super::delegate::dispatch_policy;
use super::OrchestrationService;
use crate::orchestration::delegation_policy::MAX_DELEGATION_DEPTH;
use crate::orchestration::refusal::ServiceRefusal;
use crate::orchestration::role_resolver::{cannot_enforce, AgentView, EligibilityView, ModelView};
use crate::store::orchestration::{CapacityView, InterfaceMode, MutationCapability};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogAgent {
    pub agent_id: String,
    pub mode: InterfaceMode,
    /// `tools` when the agent can call Exec's tools, which a lead needs; otherwise `observed`.
    pub tier: &'static str,
    pub ready: bool,
    pub reason: Option<&'static str>,
    /// In the on-the-fly list only: false when a worker that must not change files cannot run
    /// here. A role's own candidates leave it out, because their `ready` already accounts for it.
    pub can_take_read_only: Option<bool>,
    pub models: Vec<ModelView>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogRole {
    pub role_id: String,
    pub name: String,
    pub description: String,
    pub mutation: MutationCapability,
    pub can_delegate: bool,
    pub agents: Vec<CatalogAgent>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogAdhoc {
    pub allowed: bool,
    pub may_create_writers: bool,
    pub child_mutation_ceiling: MutationCapability,
    pub can_delegate: bool,
    pub agents: Vec<CatalogAgent>,
}

/// Whether this agent may start others at all, and if not, why. Read it before reading the rest.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogSwarm {
    pub enabled: bool,
    /// `off_in_settings` is for an administrator to change, `off_for_this_chat` for the person.
    pub reason: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Catalog {
    pub swarm: CatalogSwarm,
    pub roles: Vec<CatalogRole>,
    pub capacity: CapacityView,
    pub rsi_swarm_enabled: bool,
    pub adhoc: CatalogAdhoc,
}

fn agent_of(view: &AgentView) -> CatalogAgent {
    CatalogAgent {
        agent_id: view.id.clone(),
        mode: view.mode,
        tier: if view.has_tools { "tools" } else { "observed" },
        ready: view.not_ready.is_none(),
        reason: view.not_ready,
        can_take_read_only: Some(cannot_enforce(view, MutationCapability::ReadOnly).is_none()),
        models: view.models.clone(),
    }
}

/// A role's candidate as the lead sees it. An agent Exec does not know is not ready, and
/// neither is one that cannot do what the role's mutation mode asks.
fn candidate_of(
    id: &str,
    mode: &str,
    mutation: MutationCapability,
    view: &EligibilityView,
) -> CatalogAgent {
    match view.agents.iter().find(|a| a.id == id) {
        Some(agent) => {
            let base = agent_of(agent);
            let reason = base.reason.or_else(|| cannot_enforce(agent, mutation));
            CatalogAgent {
                ready: reason.is_none(),
                reason,
                can_take_read_only: None,
                models: Vec::new(),
                ..base
            }
        }
        None => CatalogAgent {
            agent_id: id.to_string(),
            mode: InterfaceMode::parse(mode),
            tier: "observed",
            ready: false,
            reason: Some("unknown_agent"),
            can_take_read_only: None,
            models: Vec::new(),
        },
    }
}

impl OrchestrationService {
    pub fn catalog(&self, conversation_id: &str, now_ms: i64) -> Result<Catalog, ServiceRefusal> {
        let audience = self.store.orchestration_audience(conversation_id)?;
        let settings = self.ports.sources.settings(&audience)?;
        let delegation_on = settings.delegation_enabled && !audience.swarm_off;
        let reason = match (settings.delegation_enabled, audience.swarm_off) {
            (false, _) => Some("off_in_settings"),
            (true, true) => Some("off_for_this_chat"),
            (true, false) => None,
        };
        let capacity = self.store.orchestration_capacity(
            conversation_id,
            &dispatch_policy(&settings),
            now_ms,
        )?;
        let directory = self.ports.sources.directory(&audience)?;
        let view = self.ports.sources.eligibility(&audience)?;
        // A lead may delegate further only while there is room below it.
        let room_below = capacity.caller_depth + 1 < MAX_DELEGATION_DEPTH;
        let roles = directory
            .builtin
            .iter()
            .chain(&directory.organization)
            .map(|role| {
                let mutation = MutationCapability::parse(&role.mutation_capability);
                CatalogRole {
                    role_id: role.id.clone(),
                    name: role.name.clone(),
                    description: role.summary.clone(),
                    mutation,
                    can_delegate: delegation_on
                        && (role.planner_capability || role.can_delegate)
                        && room_below,
                    agents: role
                        .candidates
                        .iter()
                        .map(|c| candidate_of(&c.harness_id, &c.interface_mode, mutation, &view))
                        .collect(),
                }
            })
            .collect();
        let mutation_ceiling = if capacity.caller_may_mutate {
            MutationCapability::Mutating
        } else {
            MutationCapability::ReadOnly
        };
        Ok(Catalog {
            swarm: CatalogSwarm {
                enabled: delegation_on,
                reason,
            },
            roles,
            rsi_swarm_enabled: settings.rsi_swarm_enabled && delegation_on,
            adhoc: CatalogAdhoc {
                allowed: delegation_on,
                may_create_writers: delegation_on && capacity.caller_may_mutate,
                child_mutation_ceiling: mutation_ceiling,
                can_delegate: delegation_on && room_below,
                agents: view.agents.iter().map(agent_of).collect(),
            },
            capacity,
        })
    }
}
