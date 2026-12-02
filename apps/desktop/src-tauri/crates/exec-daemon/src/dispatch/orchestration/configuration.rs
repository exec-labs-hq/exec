//! Account-backed orchestration settings and worker roles.

use exec_domain::cloud_api::orchestration::{
    self as cloud, BuiltinRoleRouteInput, OrchestrationSettings, Role, RoleCandidateInput,
    RoleInput,
};
use exec_domain::harness_host::protocol::{HarnessId, ModelsListResult};
use exec_domain::harness_host::runtime::operations;
use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::support::store_error;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "orchestration_get_settings" => get_settings(services),
        "orchestration_update_settings" => update_settings(services, decode(payload)?),
        "orchestration_builtin_roles" => to_json(&super::support::builtin_roles_for(
            &services.runtime,
            services.cloud.as_ref(),
            &services.store,
            &context.principal.user_id,
        )),
        "orchestration_list_roles" => list_roles(services),
        "orchestration_known_models" => known_models(services, context, decode(payload)?),
        "orchestration_worker_models" => worker_models(services, context, decode(payload)?),
        "orchestration_save_role" => save_role(services, decode(payload)?),
        "orchestration_delete_role" => delete_role(services, decode(payload)?),
        other => Err(super::super::support::unsupported(other)),
    }
}

/// Read the live vendor model catalog using an owned recent workspace.
///
/// Settings cannot receive a working directory from the renderer. Selecting a
/// local, active scope here keeps the probe constrained to the signed-in user
/// while allowing adapters that require a cwd to report their real effort
/// ladder. A user without a workspace may still choose the harness default.
fn worker_models(
    services: &Services,
    context: &RequestContext,
    args: HarnessArgs,
) -> Result<serde_json::Value, ServiceError> {
    let user_id = context.principal.user_id.clone();
    let Some(thread_id) = services
        .store
        .most_recent_execution_thread_id(&user_id)
        .map_err(store_error)?
    else {
        return to_json(&ModelsListResult {
            op: "models.list".to_string(),
            harness_id: HarnessId(args.harness_id),
            models: Vec::new(),
        });
    };
    to_json(
        &services
            .runtime
            .block_on(operations::discovery::harness_models(
                services.harness.clone(),
                services.tasks.clone(),
                user_id,
                thread_id,
                args.harness_id,
            ))?,
    )
}

fn get_settings(services: &Services) -> Result<serde_json::Value, ServiceError> {
    to_json(
        &services
            .runtime
            .block_on(cloud::get_settings(services.cloud.as_ref()))?,
    )
}

fn update_settings(
    services: &Services,
    args: SettingsArgs,
) -> Result<serde_json::Value, ServiceError> {
    to_json(&services.runtime.block_on(cloud::update_settings(
        services.cloud.as_ref(),
        args.settings,
    ))?)
}

fn list_roles(services: &Services) -> Result<serde_json::Value, ServiceError> {
    to_json(
        &services
            .runtime
            .block_on(cloud::list_roles(services.cloud.as_ref()))?,
    )
}

fn known_models(
    services: &Services,
    context: &RequestContext,
    args: HarnessArgs,
) -> Result<serde_json::Value, ServiceError> {
    let rows = services
        .store
        .known_harness_models(&context.principal.user_id, &args.harness_id)
        .map_err(store_error)?;
    let models: Vec<KnownModel> = rows
        .into_iter()
        .map(|(model_id, display_name)| KnownModel {
            model_id,
            display_name,
        })
        .collect();
    to_json(&models)
}

fn save_role(services: &Services, args: SaveRoleArgs) -> Result<serde_json::Value, ServiceError> {
    save_role_with(&services.runtime, services.cloud.as_ref(), args)
}

fn save_role_with(
    runtime: &tokio::runtime::Handle,
    gateway: &dyn exec_domain::cloud_api::CloudGateway,
    args: SaveRoleArgs,
) -> Result<serde_json::Value, ServiceError> {
    if let Some(role_id) = args.role.id.as_deref() {
        if let Some(built_in) = exec_domain::orchestration::builtins::built_in_role(role_id) {
            if !matches_built_in_definition(&args.role, &built_in) {
                return Err(ServiceError::new(
                    "invalid_request",
                    "Only this worker's coding-agent order can be changed.",
                    false,
                ));
            }
            validate_role_candidates(&built_in.mutation_capability, &args.role.candidates)?;
            let route = runtime.block_on(cloud::save_builtin_role_route(
                gateway,
                &built_in.id,
                BuiltinRoleRouteInput {
                    candidates: args.role.candidates,
                },
            ))?;
            let mut saved = built_in;
            saved.candidates = route.candidates;
            saved.route_customized = true;
            return to_json(&saved);
        }
    }
    if args.role.name.trim().is_empty() {
        return Err(ServiceError::new(
            "invalid_request",
            "Give this role a name.",
            false,
        ));
    }
    validate_role_candidates(&args.role.mutation_capability, &args.role.candidates)?;
    to_json(&runtime.block_on(cloud::save_role(gateway, args.role))?)
}

fn validate_role_candidates(
    mutation_capability: &str,
    candidates: &[RoleCandidateInput],
) -> Result<(), ServiceError> {
    if mutation_capability == "read_only"
        && candidates.iter().any(|c| {
            c.interface_mode != "managed"
                || !exec_domain::sessions::requirements::enforces_read_only(&c.harness_id)
        })
    {
        return Err(ServiceError::new(
            "invalid_request",
            "Read-only worker roles can only use coding agents that enforce read-only access.",
            false,
        ));
    }
    Ok(())
}

fn matches_built_in_definition(input: &RoleInput, built_in: &Role) -> bool {
    input.name == built_in.name
        && input.summary == built_in.summary
        && input.instructions == built_in.instructions
        && input.mutation_capability == built_in.mutation_capability
        && input.planner_capability == built_in.planner_capability
        && input.can_delegate == built_in.can_delegate
        && input.skill_id == built_in.skill_id
}

fn delete_role(services: &Services, args: RoleArgs) -> Result<serde_json::Value, ServiceError> {
    delete_role_with(&services.runtime, services.cloud.as_ref(), args)
}

fn delete_role_with(
    runtime: &tokio::runtime::Handle,
    gateway: &dyn exec_domain::cloud_api::CloudGateway,
    args: RoleArgs,
) -> Result<serde_json::Value, ServiceError> {
    if let Some(built_in) = exec_domain::orchestration::builtins::built_in_role(&args.role_id) {
        runtime.block_on(cloud::delete_builtin_role_route(gateway, &built_in.id))?;
        return to_json(&());
    }
    runtime.block_on(cloud::delete_role(gateway, &args.role_id))?;
    to_json(&())
}

fn decode<T: for<'de> Deserialize<'de>>(payload: serde_json::Value) -> Result<T, ServiceError> {
    super::super::support::decode(payload)
}

fn to_json<T: Serialize>(value: &T) -> Result<serde_json::Value, ServiceError> {
    super::super::support::to_json(value)
}

#[derive(Deserialize)]
struct SettingsArgs {
    settings: OrchestrationSettings,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct HarnessArgs {
    harness_id: String,
}

#[derive(Deserialize)]
struct SaveRoleArgs {
    role: RoleInput,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RoleArgs {
    role_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KnownModel {
    model_id: String,
    display_name: String,
}

#[cfg(test)]
#[path = "configuration_tests.rs"]
mod tests;
