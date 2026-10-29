//! Agent readiness and model checks for the candidates a role would run on.

use super::RoleError;
use crate::cloud_api::orchestration::RoleCandidate;
use crate::orchestration::adhoc_spec::AgentChoice;
use crate::orchestration::role_snapshot::{RoleSource, SnapshotCandidate};
use crate::sessions::requirements::enforces_read_only;
use crate::store::orchestration::{InterfaceMode, MutationCapability};

use super::Draft;

/// The most valid ids an `unknown_model` refusal lists.
const VALID_IDS_SHOWN: usize = 12;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelView {
    pub id: String,
    /// Efforts this model offers. Empty when they are not known.
    pub efforts: Vec<String>,
}

/// What the caller knows about one agent right now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentView {
    pub id: String,
    pub mode: InterfaceMode,
    /// Whether the agent can call tools, which a worker that delegates needs.
    pub has_tools: bool,
    /// Why the agent cannot take work, or `None` when it is enabled and ready.
    pub not_ready: Option<&'static str>,
    /// Models the agent offers. Empty when the list is not known.
    pub models: Vec<ModelView>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EligibilityView {
    pub agents: Vec<AgentView>,
}

impl EligibilityView {
    fn find(&self, id: &str) -> Option<&AgentView> {
        self.agents.iter().find(|agent| agent.id == id)
    }
}

/// A role does not offer the agent that was asked for: say why when the agent
/// is known to be unready, and otherwise that the role has no such agent.
pub(super) fn not_offered(agent: &str, view: &EligibilityView) -> RoleError {
    match view.agents.iter().find(|a| a.id == agent) {
        Some(AgentView {
            not_ready: Some(reason),
            ..
        }) => RoleError::AgentNotReady {
            agent: agent.to_string(),
            reason,
        },
        _ => RoleError::NoEligibleAgent,
    }
}

/// Keep only the one agent an item asked for out of the role's own agents. An agent that is
/// simply not one of them is refused with the ones that are, so the caller can fix the call.
pub(super) fn restrict_to_agent(
    draft: &mut Draft,
    agent: &str,
    view: &EligibilityView,
) -> Result<(), RoleError> {
    let valid: Vec<String> = draft
        .candidates
        .iter()
        .map(|c| c.harness_id.clone())
        .collect();
    draft.candidates.retain(|c| c.harness_id == agent);
    if !draft.candidates.is_empty() {
        return Ok(());
    }
    Err(match not_offered(agent, view) {
        RoleError::NoEligibleAgent => RoleError::AgentNotInRole {
            agent: agent.to_string(),
            valid,
        },
        unready => unready,
    })
}

pub(super) fn candidate_of(
    choice: AgentChoice,
    position: i64,
    view: &EligibilityView,
) -> RoleCandidate {
    let mode = view
        .find(&choice.agent)
        .map_or(InterfaceMode::Managed, |a| a.mode);
    RoleCandidate {
        position,
        interface_mode: mode.as_str().to_string(),
        harness_id: choice.agent,
        model_id: choice.model,
        model_effort: choice.effort,
    }
}

/// A spec may name a model and effort only for a managed agent, and an effort
/// only with a model. Unknown agents are left to the readiness check.
pub(super) fn check_spec_shape(
    primary: &AgentChoice,
    fallback: Option<&AgentChoice>,
    view: &EligibilityView,
) -> Result<(), RoleError> {
    for (choice, prefix) in [(Some(primary), ""), (fallback, "fallback.")] {
        let Some(choice) = choice else { continue };
        let invalid = |field: &str| RoleError::InvalidSpec {
            field: format!("{prefix}{field}"),
        };
        if choice.effort.is_some() && choice.model.is_none() {
            return Err(invalid("effort"));
        }
        if view
            .find(&choice.agent)
            .is_some_and(|a| a.mode == InterfaceMode::Terminal)
        {
            if choice.model.is_some() {
                return Err(invalid("model"));
            }
            if choice.effort.is_some() {
                return Err(invalid("effort"));
            }
        }
    }
    Ok(())
}

/// The candidates the role may actually run on.
///
/// A spec chose its agents, so every one must be ready. A Settings role lists
/// alternatives, so the ready ones are kept and having none is the error.
pub(super) fn eligible(
    draft: &Draft,
    view: &EligibilityView,
) -> Result<Vec<RoleCandidate>, RoleError> {
    let mut kept = Vec::new();
    for candidate in &draft.candidates {
        let refusal = match view.find(&candidate.harness_id) {
            None => Some("unknown_agent"),
            Some(agent) => agent
                .not_ready
                .or_else(|| cannot_enforce(agent, draft.mutation)),
        };
        match (refusal, draft.source) {
            (None, _) => kept.push(candidate.clone()),
            (Some(reason), RoleSource::Adhoc) => {
                return Err(RoleError::AgentNotReady {
                    agent: candidate.harness_id.clone(),
                    reason,
                })
            }
            (Some(_), _) => {}
        }
    }
    if kept.is_empty() {
        return Err(RoleError::NoEligibleAgent);
    }
    for candidate in &kept {
        let Some(agent) = view.find(&candidate.harness_id) else {
            continue;
        };
        if draft.can_delegate && !agent.has_tools {
            return Err(RoleError::AgentNotReady {
                agent: agent.id.clone(),
                reason: "no_tools",
            });
        }
        check_model(candidate, agent)?;
    }
    Ok(kept)
}

/// Why a ready agent still cannot take work that must not change files.
pub fn cannot_enforce(agent: &AgentView, mutation: MutationCapability) -> Option<&'static str> {
    (mutation == MutationCapability::ReadOnly
        && agent.mode == InterfaceMode::Managed
        && !enforces_read_only(&agent.id))
    .then_some("cannot_enforce_read_only")
}

/// A model and effort must be offered by the agent, when it says what it offers.
fn check_model(candidate: &RoleCandidate, agent: &AgentView) -> Result<(), RoleError> {
    let Some(model_id) = &candidate.model_id else {
        return Ok(());
    };
    let unknown = |valid: Vec<String>| RoleError::UnknownModel {
        valid: valid.into_iter().take(VALID_IDS_SHOWN).collect(),
    };
    if agent.models.is_empty() {
        return Ok(());
    }
    let Some(model) = agent.models.iter().find(|m| &m.id == model_id) else {
        return Err(unknown(agent.models.iter().map(|m| m.id.clone()).collect()));
    };
    match &candidate.model_effort {
        Some(effort) if !model.efforts.is_empty() && !model.efforts.contains(effort) => {
            Err(unknown(model.efforts.clone()))
        }
        _ => Ok(()),
    }
}

pub(super) fn to_snapshot(candidates: &[RoleCandidate]) -> Vec<SnapshotCandidate> {
    candidates
        .iter()
        .map(|c| SnapshotCandidate {
            position: c.position,
            mode: c.interface_mode.clone(),
            agent: c.harness_id.clone(),
            model: c.model_id.clone(),
            effort: c.model_effort.clone(),
        })
        .collect()
}
