use exec_domain::harness_host::runtime::operations;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json};
use super::super::terminal_agents;
use crate::services::Services;

pub(super) fn install_agent(
    services: &Services,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: InstallAgentArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::install::harness_install_agent(args.harness_id))?,
    )
}

pub(super) fn set_api_key(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ApiKeyArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::credentials::harness_set_api_key(
                services.harness.clone(),
                user_id,
                args.harness_id,
                args.target_id,
                args.api_key,
            ))?,
    )
}

pub(super) fn set_enabled(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: SetEnabledArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::settings::harness_set_enabled(
                services.harness.clone(),
                user_id,
                args.harness_id,
                args.enabled,
            ))?,
    )
}

pub(super) fn set_executable_path(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: SetExecutableArgs = decode(payload)?;
    let inventory =
        services
            .runtime
            .block_on(operations::settings::harness_set_executable_path(
                services.harness.clone(),
                user_id,
                args.harness_id,
                args.target_id,
                args.executable_path,
            ))?;
    services.terminal_agents.bump_revision();
    terminal_agents::announce(services, services.terminal_agents.revision());
    to_json(&inventory)
}

pub(super) fn start_sign_in(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ConfigurationTargetArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::credentials::harness_start_sign_in(
                services.harness.clone(),
                user_id,
                args.harness_id,
                args.target_id,
            ))?,
    )
}

pub(super) fn verify_connection(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: VerifyConnectionArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::connection_check::harness_verify_connection(
                services.harness.clone(),
                user_id,
                args.harness_id,
                args.enable_on_success,
            ))?,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ApiKeyArgs {
    harness_id: String,
    target_id: String,
    api_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct InstallAgentArgs {
    harness_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SetEnabledArgs {
    harness_id: String,
    enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SetExecutableArgs {
    harness_id: String,
    target_id: String,
    executable_path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ConfigurationTargetArgs {
    harness_id: String,
    target_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct VerifyConnectionArgs {
    harness_id: String,
    #[serde(default)]
    enable_on_success: bool,
}
