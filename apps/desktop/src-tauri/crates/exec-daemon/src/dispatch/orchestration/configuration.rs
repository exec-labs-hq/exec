//! Organization-backed orchestration settings and worker roles.

use exec_domain::cloud_api::orchestration::{self as cloud, OrchestrationSettings, RoleInput};
use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::support::{active_org, store_error, viewer_org};
use crate::dispatch::RequestContext;
use crate::services::Services;

const DEFAULT_SETTINGS: OrchestrationSettings = OrchestrationSettings {
    max_active_workers: 4,
    max_active_mutation_workers: 1,
    open_tabs_in_background: true,
    delegation_enabled: true,
};

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "orchestration_get_settings" => get_settings(services, context),
        "orchestration_update_settings" => update_settings(services, context, decode(payload)?),
        "orchestration_builtin_roles" => {
            to_json(&exec_domain::orchestration::builtins::built_in_roles())
        }
        "orchestration_list_roles" => list_roles(services, context),
        "orchestration_known_models" => known_models(services, context, decode(payload)?),
        "orchestration_save_role" => save_role(services, context, decode(payload)?),
        "orchestration_delete_role" => delete_role(services, context, decode(payload)?),
        other => Err(super::super::support::unsupported(other)),
    }
}

fn get_settings(
    services: &Services,
    context: &RequestContext,
) -> Result<serde_json::Value, ServiceError> {
    let settings = match viewer_org(&context.principal) {
        Some(organization_id) => services.runtime.block_on(cloud::get_settings(
            services.cloud.as_ref(),
            organization_id,
        ))?,
        None => DEFAULT_SETTINGS,
    };
    to_json(&settings)
}

fn update_settings(
    services: &Services,
    context: &RequestContext,
    args: SettingsArgs,
) -> Result<serde_json::Value, ServiceError> {
    let organization_id = active_org(&context.principal)?;
    to_json(&services.runtime.block_on(cloud::update_settings(
        services.cloud.as_ref(),
        organization_id,
        args.settings,
    ))?)
}

fn list_roles(
    services: &Services,
    context: &RequestContext,
) -> Result<serde_json::Value, ServiceError> {
    let roles = match viewer_org(&context.principal) {
        Some(organization_id) => services
            .runtime
            .block_on(cloud::list_roles(services.cloud.as_ref(), organization_id))?,
        None => Vec::new(),
    };
    to_json(&roles)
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

fn save_role(
    services: &Services,
    context: &RequestContext,
    args: SaveRoleArgs,
) -> Result<serde_json::Value, ServiceError> {
    let organization_id = active_org(&context.principal)?;
    if args.role.name.trim().is_empty() {
        return Err(ServiceError::new(
            "invalid_request",
            "Give this role a name.",
            false,
        ));
    }
    to_json(&services.runtime.block_on(cloud::save_role(
        services.cloud.as_ref(),
        organization_id,
        args.role,
    ))?)
}

fn delete_role(
    services: &Services,
    context: &RequestContext,
    args: RoleArgs,
) -> Result<serde_json::Value, ServiceError> {
    let organization_id = active_org(&context.principal)?;
    services.runtime.block_on(cloud::delete_role(
        services.cloud.as_ref(),
        organization_id,
        &args.role_id,
    ))?;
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
