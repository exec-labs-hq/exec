//! What the service needs from outside the ledger to delegate.
//!
//! Roles live in the organization's Settings, agent readiness depends on what
//! is installed and signed in, and the switches are Settings too. None of that
//! is the ledger's, so the service asks for it through this one port, and the
//! daemon answers from the real sources.

use crate::orchestration::refusal::ServiceRefusal;
use crate::orchestration::role_resolver::{EligibilityView, RoleDirectory};
use crate::store::orchestration::Audience;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DelegationSettings {
    pub delegation_enabled: bool,
    pub rsi_swarm_enabled: bool,
    /// Agents that may run at once on this machine.
    pub machine_running_ceiling: i64,
}

pub trait DelegationSources: Send + Sync {
    fn settings(&self, audience: &Audience) -> Result<DelegationSettings, ServiceRefusal>;
    /// The roles the audience may name: built-in and organization.
    fn directory(&self, audience: &Audience) -> Result<RoleDirectory, ServiceRefusal>;
    /// Which agents are enabled and ready right now, with the models they offer.
    fn eligibility(&self, audience: &Audience) -> Result<EligibilityView, ServiceRefusal>;
    /// Sessions the live Host physically holds right now (idle, parked and quarantined
    /// included), or `None` when unknown, which queues Host-bound work for a tick.
    /// A source with no Host holds none.
    fn loaded_sessions(&self, _audience: &Audience) -> Option<Vec<String>> {
        Some(Vec::new())
    }
}
