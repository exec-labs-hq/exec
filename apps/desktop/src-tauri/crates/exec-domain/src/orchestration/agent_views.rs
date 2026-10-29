//! Which coding agents can take delegated work right now, as the role resolver reads them.
//!
//! Pure over what the caller gathered: which agents a person enabled, the models
//! each offers, and the terminal agents Exec found. An agent that is enabled but
//! cannot receive a task is listed as not ready with the reason, never hidden.

use std::collections::{BTreeMap, HashSet};

use super::delegation_policy::{ERR_AGENT_DISABLED, ERR_AGENT_NOT_READY};
use super::eligibility::terminal_agent_tier;
use super::launch_profile::managed_launch_profile;
use super::role_resolver::{AgentView, ModelView};
use crate::sessions::requirements::supports_exec_mcp;
use crate::store::orchestration::InterfaceMode;
use crate::terminal_agents::{AgentCatalogItem, AgentReadiness, CURATED_TERMINAL_PREFIX};

/// Managed agents that have a certified way to receive a delegated opening message.
const MANAGED_AGENTS: [&str; 4] = ["codex", "pi", "claude_code", "opencode"];

/// The id role candidates use for a terminal agent: a curated one by its short name.
pub fn terminal_agent_id(catalog_id: &str) -> &str {
    catalog_id
        .strip_prefix(CURATED_TERMINAL_PREFIX)
        .unwrap_or(catalog_id)
}

/// Settings saves a curated terminal agent as its qualified id (`terminal:curated:antigravity`),
/// but the resolver and the lead know it by its short name. Bring every terminal candidate to the
/// short name once, where roles enter the directory, so an agent a person picked in Settings is
/// found instead of reading as an unknown one.
pub fn normalize_terminal_candidates(roles: &mut [crate::cloud_api::orchestration::Role]) {
    for candidate in roles.iter_mut().flat_map(|role| role.candidates.iter_mut()) {
        if candidate.interface_mode == "terminal" {
            let short = terminal_agent_id(&candidate.harness_id).to_string();
            candidate.harness_id = short;
        }
    }
}

pub fn agent_views(
    enabled: &HashSet<String>,
    models: &BTreeMap<String, Vec<ModelView>>,
    terminal: &[AgentCatalogItem],
) -> Vec<AgentView> {
    let managed = MANAGED_AGENTS.iter().map(|id| AgentView {
        id: (*id).to_string(),
        mode: InterfaceMode::Managed,
        // Only an agent that attaches Exec's tools can call them, which a lead must.
        has_tools: supports_exec_mcp(id),
        not_ready: if !enabled.contains(*id) {
            Some(ERR_AGENT_DISABLED)
        } else if managed_launch_profile(id).is_none() {
            Some(ERR_AGENT_NOT_READY)
        } else {
            None
        },
        models: models.get(*id).cloned().unwrap_or_default(),
    });
    let terminals = terminal.iter().map(|item| AgentView {
        id: terminal_agent_id(&item.id).to_string(),
        mode: InterfaceMode::Terminal,
        has_tools: terminal_agent_tier(&item.id) == "tools",
        not_ready: if !item.enabled {
            Some(ERR_AGENT_DISABLED)
        } else if !matches!(item.readiness, AgentReadiness::Ready) || !item.accepts_launch_prompt {
            Some(item.reason.unwrap_or(ERR_AGENT_NOT_READY))
        } else {
            None
        },
        models: Vec::new(),
    });
    managed.chain(terminals).collect()
}

#[cfg(test)]
#[path = "agent_views_tests.rs"]
mod tests;
