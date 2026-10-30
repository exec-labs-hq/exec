//! Why a role could not be resolved, each with its stable `details.code`.

use crate::orchestration::refusal::ServiceRefusal;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RoleError {
    DelegationDisabled,
    RsiSwarmDisabled,
    NestedWorktreeNotAllowed,
    /// The argument that is wrong: `role` for the one-of rule, `baseCommitSha`.
    InvalidArguments(&'static str),
    UnknownRole {
        valid: Vec<String>,
    },
    InvalidSpec {
        field: String,
    },
    ExceedsParent,
    DepthExceeded,
    AgentNotReady {
        agent: String,
        reason: &'static str,
    },
    NoEligibleAgent,
    /// The agent asked for is not one the role runs on; `valid` are the ones it does.
    AgentNotInRole {
        agent: String,
        valid: Vec<String>,
    },
    UnknownModel {
        valid: Vec<String>,
    },
    PromptTooLarge {
        bytes: usize,
        max_bytes: usize,
    },
}

impl RoleError {
    pub const fn code(&self) -> &'static str {
        match self {
            Self::DelegationDisabled => "delegation_disabled",
            Self::RsiSwarmDisabled => "rsi_swarm_disabled",
            Self::NestedWorktreeNotAllowed => "nested_worktree_not_allowed",
            Self::InvalidArguments(_) => "invalid_arguments",
            Self::UnknownRole { .. } => "unknown_role",
            Self::InvalidSpec { .. } => "invalid_spec",
            Self::ExceedsParent => "exceeds_parent",
            Self::DepthExceeded => "depth_exceeded",
            Self::AgentNotReady { .. } => "agent_not_ready",
            Self::NoEligibleAgent => "no_eligible_agent",
            Self::AgentNotInRole { .. } => "agent_not_in_role",
            Self::UnknownModel { .. } => "unknown_model",
            Self::PromptTooLarge { .. } => "prompt_too_large",
        }
    }
}

impl RoleError {
    /// The refusal a caller reads: the code plus whatever lets it fix the call.
    pub fn into_refusal(self) -> ServiceRefusal {
        let refusal = ServiceRefusal::new(self.code());
        match self {
            Self::InvalidArguments(field) => refusal.with("field", field),
            Self::InvalidSpec { field } => refusal.with("field", field),
            Self::UnknownRole { valid } | Self::UnknownModel { valid } => {
                refusal.with("valid", valid)
            }
            Self::AgentNotInRole { agent, valid } => {
                refusal.with("agent", agent).with("valid", valid)
            }
            Self::AgentNotReady { agent, reason } => {
                refusal.with("agent", agent).with("reason", reason)
            }
            Self::PromptTooLarge { bytes, max_bytes } => {
                refusal.with("bytes", bytes).with("maxBytes", max_bytes)
            }
            _ => refusal,
        }
    }
}
