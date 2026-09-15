//! Harness commands whose final presentation step is native-owned.

use std::path::PathBuf;

use exec_domain::harness_host::runtime::artifact_support::safe_export_name;
use exec_domain::harness_host::runtime::operations::artifacts::{
    harness_artifact_export_copy, harness_artifact_local_path,
};
use exec_domain::harness_host::runtime::operations::settings::{
    harness_configuration_path, resolve_configuration_open_target,
};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;
use crate::wire::{WireShellEffect, WireShellEffectResult};

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "harness_artifact_save_copy" | "harness_artifact_open_local" | "harness_open_configuration"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "harness_artifact_save_copy" => save_copy(services, context, decode(payload)?),
        "harness_artifact_open_local" => {
            let args: ArtifactArgs = decode(payload)?;
            open_local(services, context, args.artifact_id)
        }
        "harness_open_configuration" => open_configuration(services, context, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

/// Reveals a harness configuration file. The daemon resolves and scopes the
/// path; the desktop performs the actual OS open. On a headless host the open
/// effect is unavailable and the caller gets a clear, non-retryable error.
fn open_configuration(
    services: &Services,
    context: &RequestContext,
    args: ConfigurationArgs,
) -> Result<serde_json::Value, ServiceError> {
    let path = services.runtime.block_on(harness_configuration_path(
        services.harness.clone(),
        context.principal.user_id.clone(),
        args.harness_id,
        args.target_id,
    ))?;
    let target = resolve_configuration_open_target(path, &services.home_root)?;
    match services.runtime.block_on(services.session.shell_effect(
        WireShellEffect::OpenLocalPath {
            path: target.to_string_lossy().into_owned(),
        },
    ))? {
        WireShellEffectResult::Completed => to_json(&()),
        _ => Err(configuration_open_error()),
    }
}

fn configuration_open_error() -> ServiceError {
    ServiceError::new(
        "harness_setting_unavailable",
        "The coding agent configuration could not be opened.",
        true,
    )
}

fn save_copy(
    services: &Services,
    context: &RequestContext,
    args: ArtifactArgs,
) -> Result<serde_json::Value, ServiceError> {
    let suggested_name = args.suggested_name.ok_or_else(local_output_error)?;
    let result = services.runtime.block_on(services.session.shell_effect(
        WireShellEffect::ChooseArtifactSavePath {
            suggested_name: safe_export_name(&suggested_name),
        },
    ))?;
    let WireShellEffectResult::ChosenPath {
        path: Some(destination),
    } = result
    else {
        return match result {
            WireShellEffectResult::ChosenPath { path: None } => to_json(&false),
            _ => Err(local_output_error()),
        };
    };
    if destination.trim().is_empty() {
        return Err(local_output_error());
    }
    services.runtime.block_on(harness_artifact_export_copy(
        services.harness.clone(),
        context.principal.user_id.clone(),
        args.artifact_id,
        PathBuf::from(destination),
    ))?;
    to_json(&true)
}

fn open_local(
    services: &Services,
    context: &RequestContext,
    artifact_id: String,
) -> Result<serde_json::Value, ServiceError> {
    let path = services.runtime.block_on(harness_artifact_local_path(
        services.harness.clone(),
        context.principal.user_id.clone(),
        artifact_id,
    ))?;
    match services.runtime.block_on(services.session.shell_effect(
        WireShellEffect::OpenLocalPath {
            path: path.to_string_lossy().into_owned(),
        },
    ))? {
        WireShellEffectResult::Completed => to_json(&()),
        _ => Err(local_output_error()),
    }
}

fn local_output_error() -> ServiceError {
    ServiceError::new(
        "local_output_unavailable",
        "This local output is not available.",
        false,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ArtifactArgs {
    artifact_id: String,
    #[serde(default)]
    suggested_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ConfigurationArgs {
    harness_id: String,
    target_id: String,
}
