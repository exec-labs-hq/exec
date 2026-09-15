//! Read-only local coding-harness usage projection.

use exec_domain::agent_sessions::{
    integrations,
    types::{session_error, AgentSessionReason},
    usage::{self, CodingHarnessUsageReport, UsageProjectionScope},
};
use exec_domain::reliability::ServiceError;

use super::catalog;
use crate::services::Services;

pub(super) fn report(
    services: &Services,
    user_id: &str,
    repository_id: Option<String>,
    lookback_days: Option<u16>,
) -> Result<CodingHarnessUsageReport, ServiceError> {
    let lookback_days = lookback_days.unwrap_or(7);
    if !usage::valid_lookback_days(lookback_days) {
        return Err(session_error(AgentSessionReason::Internal));
    }
    let installed = services
        .terminal_agents
        .installed_curated_ids(&services.store, user_id);
    let enabled = integrations::resolve_enabled(&services.store, user_id, &installed)
        .map_err(|_| ServiceError::internal())?;
    let (repositories, scope) = match repository_id {
        Some(repository_id) => (
            vec![services
                .store
                .observation_repository(user_id, &repository_id)
                .map_err(|_| ServiceError::internal())?
                .ok_or_else(|| session_error(AgentSessionReason::RepositoryUnavailable))?],
            UsageProjectionScope::CurrentProject,
        ),
        None => (
            services
                .store
                .observation_repositories(user_id)
                .map_err(|_| ServiceError::internal())?,
            UsageProjectionScope::AllProjects,
        ),
    };
    Ok(services.coding_harness_usage.report(
        &catalog::home(services)?,
        user_id,
        repositories,
        enabled,
        lookback_days,
        scope,
    ))
}
