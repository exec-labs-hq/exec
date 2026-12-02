//! Shared authorization and portable helpers for orchestration commands.

use exec_domain::cloud_api::orchestration::{self as cloud, BuiltinRoleRoute, Role};
use exec_domain::orchestration::delegation_policy::{
    MAX_ACTIVE_MUTATION_WORKERS_IN_RUN, MAX_ACTIVE_WORKERS_IN_RUN,
};
use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::AdmissionLimits;

use crate::services::Services;

pub(super) fn store_error(message: String) -> ServiceError {
    ServiceError::new("orchestration_unavailable", message, false)
}

pub(super) fn limits_from(settings: cloud::OrchestrationSettings) -> AdmissionLimits {
    AdmissionLimits {
        max_active_workers: MAX_ACTIVE_WORKERS_IN_RUN,
        max_active_mutation_workers: MAX_ACTIVE_MUTATION_WORKERS_IN_RUN,
        delegation_enabled: settings.delegation_enabled,
    }
}

pub(super) fn resolve_role(
    services: &Services,
    user_id: &str,
    role_id: &str,
) -> Result<Option<Role>, ServiceError> {
    if exec_domain::orchestration::builtins::is_built_in(role_id) {
        return Ok(builtin_roles_for(
            &services.runtime,
            services.cloud.as_ref(),
            &services.store,
            user_id,
        )
        .into_iter()
        .find(|role| role.id == role_id || role.slug == role_id));
    }
    services
        .runtime
        .block_on(cloud::get_role(services.cloud.as_ref(), role_id))
}

/// A failed cloud read leaves the account's local defaults available offline.
pub(crate) fn builtin_roles_for(
    runtime: &tokio::runtime::Handle,
    cloud: &dyn exec_domain::cloud_api::CloudGateway,
    store: &exec_domain::store::Store,
    user_id: &str,
) -> Vec<Role> {
    let enabled = store.enabled_harness_ids(user_id).unwrap_or_else(|_| {
        tracing::warn!(target: "orchestration", code = "workspace_unavailable", "worker route enablement unavailable");
        Default::default()
    });
    let mut roles = exec_domain::orchestration::builtins::built_in_roles_for(&enabled);
    match runtime.block_on(cloud::list_builtin_role_routes(cloud)) {
        Ok(routes) => apply_builtin_role_routes(&mut roles, &routes),
        Err(error) => {
            tracing::warn!(
                target: "orchestration",
                code = %error.code,
                "could not load saved built-in role routes; using automatic fallback"
            );
            for role in &mut roles {
                role.route_degraded = true;
            }
        }
    }
    roles
}

pub(super) fn apply_builtin_role_routes(roles: &mut [Role], routes: &[BuiltinRoleRoute]) {
    for role in roles {
        if let Some(route) = routes.iter().find(|route| route.role_id == role.id) {
            // A malformed or partially deleted override must never make a
            // default worker unlaunchable.
            if !route.candidates.is_empty() {
                role.candidates = route.candidates.clone();
                role.route_customized = true;
                role.route_degraded = false;
            }
        }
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

#[cfg(test)]
mod tests {
    use super::{apply_builtin_role_routes, builtin_roles_for};
    use exec_domain::cloud_api::orchestration::{BuiltinRoleRoute, RoleCandidate};

    #[test]
    fn defaults_use_the_accounts_connected_coding_agents() {
        let root = tempfile::tempdir().unwrap();
        let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
        let services = &daemon.services;
        services
            .store
            .lock_connection()
            .unwrap()
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES
             ('antigravity','antigravity@example.test',1,1), ('other','other@example.test',1,1);",
            )
            .unwrap();
        services
            .store
            .set_harness_enabled("antigravity", "antigravity_cli", true, 1)
            .unwrap();
        services
            .store
            .set_harness_enabled("other", "copilot", true, 1)
            .unwrap();
        services
            .store
            .set_harness_enabled("other", "opencode", true, 1)
            .unwrap();

        let roles_for = |user_id| {
            builtin_roles_for(
                &services.runtime,
                services.cloud.as_ref(),
                &services.store,
                user_id,
            )
        };
        let roles = roles_for("antigravity");
        assert_eq!(roles.len(), 8);
        for role in &roles {
            assert_eq!(
                role.candidates
                    .iter()
                    .map(|c| c.harness_id.as_str())
                    .collect::<Vec<_>>(),
                ["antigravity_cli"],
                "{}",
                role.id
            );
        }
        for role in roles_for("other") {
            let expected: &[_] = if role.mutation_capability == "read_only" {
                &["copilot"]
            } else {
                &["opencode", "copilot"]
            };
            assert_eq!(
                role.candidates
                    .iter()
                    .map(|c| c.harness_id.as_str())
                    .collect::<Vec<_>>(),
                expected,
                "{}",
                role.id
            );
        }
        assert!(roles_for("unknown")
            .iter()
            .all(|role| role.candidates.is_empty()));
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
        assert_eq!(roles[0].candidates[0].harness_id, "antigravity_cli");
        assert!(!roles[0].route_customized);
        roles[0].route_degraded = true;
        apply_builtin_role_routes(
            &mut roles,
            &[BuiltinRoleRoute {
                role_id: "builtin_planner".to_owned(),
                candidates: replacement,
            }],
        );
        assert_eq!(roles[0].candidates[0].harness_id, "codex");
        assert!(roles[0].route_customized);
        assert!(!roles[0].route_degraded);
    }

    #[test]
    fn failed_cloud_route_load_marks_builtin_roles_degraded() {
        let root = tempfile::tempdir().unwrap();
        let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
        let services = &daemon.services;
        let roles = builtin_roles_for(
            &services.runtime,
            services.cloud.as_ref(),
            &services.store,
            "user-offline",
        );
        assert_eq!(roles.len(), 8);
        assert!(roles
            .iter()
            .all(|role| role.route_degraded && !role.route_customized));
    }
}
