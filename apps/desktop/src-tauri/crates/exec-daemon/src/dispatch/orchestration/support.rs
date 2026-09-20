//! Shared authorization and portable helpers for orchestration commands.

use std::sync::Arc;

use exec_domain::cloud_api::orchestration::{self as cloud, BuiltinRoleRoute, Role};
use exec_domain::event_sink::EventSink;
use exec_domain::execution_context::{AppContext, Clock, PrincipalProvider};
use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::AdmissionLimits;
use exec_domain::VerifiedPrincipal;

use crate::services::Services;

pub(super) fn active_org(principal: &VerifiedPrincipal) -> Result<&str, ServiceError> {
    principal
        .organization_id
        .as_deref()
        .ok_or_else(organization_required)
}

pub(super) fn organization_required() -> ServiceError {
    ServiceError::new(
        "organization_required",
        "Choose a workspace to configure delegation.",
        false,
    )
}

pub(super) fn viewer_org(principal: &VerifiedPrincipal) -> Option<&str> {
    principal.organization_id.as_deref()
}

pub(super) fn store_error(message: String) -> ServiceError {
    ServiceError::new("orchestration_unavailable", message, false)
}

pub(super) fn limits_from(settings: cloud::OrchestrationSettings) -> AdmissionLimits {
    AdmissionLimits {
        max_active_workers: settings.max_active_workers,
        max_active_mutation_workers: settings.max_active_mutation_workers,
        delegation_enabled: settings.delegation_enabled,
    }
}

pub(super) fn resolve_role(
    services: &Services,
    organization_id: &str,
    role_id: &str,
) -> Result<Option<Role>, ServiceError> {
    if exec_domain::orchestration::builtins::is_built_in(role_id) {
        return Ok(effective_builtin_roles(services, Some(organization_id))
            .into_iter()
            .find(|role| role.id == role_id || role.slug == role_id));
    }
    services.runtime.block_on(cloud::get_role(
        services.cloud.as_ref(),
        organization_id,
        role_id,
    ))
}

/// Resolves product-default roles locally so a signed-in person can delegate
/// before cloud projection has assigned an organization. Organization-owned
/// roles remain unavailable without their owning organization.
pub(super) fn resolve_delegation_role(
    services: &Services,
    organization_id: Option<&str>,
    role_id: &str,
) -> Result<Option<Role>, ServiceError> {
    if exec_domain::orchestration::builtins::is_built_in(role_id) {
        return Ok(effective_builtin_roles(services, organization_id)
            .into_iter()
            .find(|role| role.id == role_id || role.slug == role_id));
    }
    let organization_id = organization_id.ok_or_else(organization_required)?;
    resolve_role(services, organization_id, role_id)
}

/// Cloud settings tune local admission but must not prevent built-in workers
/// from starting while the daemon is offline.
pub(super) fn delegation_settings(
    services: &Services,
    organization_id: Option<&str>,
) -> cloud::OrchestrationSettings {
    let Some(organization_id) = organization_id else {
        return cloud::OrchestrationSettings::default();
    };
    services
        .runtime
        .block_on(cloud::get_settings(
            services.cloud.as_ref(),
            organization_id,
        ))
        .unwrap_or_default()
}

/// Applies persisted routes to immutable product-default roles. A failed cloud
/// read leaves the defaults usable, which keeps delegation available offline.
pub(super) fn effective_builtin_roles(
    services: &Services,
    organization_id: Option<&str>,
) -> Vec<Role> {
    let mut roles = exec_domain::orchestration::builtins::built_in_roles();
    let Some(organization_id) = organization_id else {
        return roles;
    };
    let Ok(routes) = services.runtime.block_on(cloud::list_builtin_role_routes(
        services.cloud.as_ref(),
        organization_id,
    )) else {
        return roles;
    };
    apply_builtin_role_routes(&mut roles, &routes);
    roles
}

pub(super) fn apply_builtin_role_routes(roles: &mut [Role], routes: &[BuiltinRoleRoute]) {
    for role in roles {
        if let Some(route) = routes.iter().find(|route| route.role_id == role.id) {
            // A malformed or partially deleted override must never make a
            // default worker unlaunchable.
            if !route.candidates.is_empty() {
                role.candidates = route.candidates.clone();
            }
        }
    }
}

pub(super) fn skill_body_for(
    services: &Services,
    organization_id: &str,
    skill_id: Option<&str>,
) -> Result<Option<String>, ServiceError> {
    let Some(skill_id) = skill_id else {
        return Ok(None);
    };
    Ok(services
        .runtime
        .block_on(cloud::list_skills(services.cloud.as_ref(), organization_id))?
        .into_iter()
        .find(|skill| skill.id == skill_id)
        .map(|skill| skill.body))
}

pub(super) fn default_worker_title(role_name: &str, task: &str) -> String {
    let first_line = task.lines().next().unwrap_or("").trim();
    if first_line.is_empty() {
        role_name.chars().take(60).collect()
    } else {
        first_line.chars().take(60).collect()
    }
}

pub(super) fn home_root<'a>(
    services: &'a Services,
    unavailable_copy: &'static str,
) -> Result<&'a std::path::Path, ServiceError> {
    services
        .visible_roots
        .root
        .parent()
        .ok_or_else(|| ServiceError::new("skills_unavailable", unavailable_copy, true))
}

pub(super) fn terminal_context(
    services: &Services,
    principal: VerifiedPrincipal,
) -> Arc<AppContext> {
    Arc::new(AppContext::new(
        Arc::new(RequestPrincipal(principal)),
        services.events.clone() as Arc<dyn EventSink>,
        services.clock.clone() as Arc<dyn Clock>,
    ))
}

struct RequestPrincipal(VerifiedPrincipal);

impl PrincipalProvider for RequestPrincipal {
    fn current_principal(&self) -> Option<VerifiedPrincipal> {
        Some(self.0.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::{active_org, apply_builtin_role_routes, default_worker_title};
    use exec_domain::cloud_api::orchestration::{BuiltinRoleRoute, RoleCandidate};
    use exec_domain::VerifiedPrincipal;

    #[test]
    fn preserves_workspace_and_title_contracts() {
        let principal = VerifiedPrincipal {
            user_id: "user-1".to_owned(),
            organization_id: None,
            organization_role: None,
        };
        let error = active_org(&principal).expect_err("missing workspace is refused");
        assert_eq!(error.code, "organization_required");
        assert_eq!(error.message, "Choose a workspace to configure delegation.");
        assert_eq!(default_worker_title("Planner", "\nsecond line"), "Planner");
        assert_eq!(
            default_worker_title("Planner", " first line\nsecond line"),
            "first line"
        );
    }

    #[test]
    fn only_a_nonempty_route_can_override_a_built_in() {
        let mut roles = exec_domain::orchestration::builtins::built_in_roles();
        let replacement = vec![RoleCandidate {
            position: 0,
            interface_mode: "managed".to_owned(),
            harness_id: "codex".to_owned(),
            model_id: Some("gpt-5.6".to_owned()),
            model_effort: Some("medium".to_owned()),
        }];
        apply_builtin_role_routes(
            &mut roles,
            &[BuiltinRoleRoute {
                role_id: "builtin_planner".to_owned(),
                candidates: Vec::new(),
            }],
        );
        assert_eq!(roles[0].candidates[0].harness_id, "opencode");
        apply_builtin_role_routes(
            &mut roles,
            &[BuiltinRoleRoute {
                role_id: "builtin_planner".to_owned(),
                candidates: replacement,
            }],
        );
        assert_eq!(roles[0].candidates[0].harness_id, "codex");
    }
}
