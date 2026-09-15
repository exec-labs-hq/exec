//! Portable validation and probe logic for coding-agent configuration.

use super::*;

pub(super) async fn probe_configuration(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: String,
    target_id: String,
) -> Result<protocol::HarnessConfigurationTarget, ServiceError> {
    let response = runtime
        .request(
            user_id,
            HarnessRequest::ConfigurationProbeRequest(ConfigurationProbeRequest {
                harness_id: HarnessId(harness_id),
                op: "configuration.probe".into(),
                target_id,
            }),
        )
        .await?;
    match response {
        HarnessResponse::ConfigurationProbeResult(ConfigurationProbeResult { target, .. }) => {
            Ok(target)
        }
        _ => Err(unexpected_response()),
    }
}

pub(super) fn validate_configuration_ids(
    harness_id: &str,
    target_id: &str,
) -> Result<(), ServiceError> {
    if harness_id.is_empty()
        || harness_id.len() > 128
        || target_id.is_empty()
        || target_id.len() > 128
    {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "Choose a coding agent setting offered by this agent.",
            false,
        ));
    }
    Ok(())
}

pub(super) fn validate_executable_path(path: &str) -> Result<String, ServiceError> {
    if path.is_empty() || path.len() > 4_096 {
        return Err(ServiceError::new(
            "invalid_executable_path",
            "Choose a valid coding agent executable.",
            false,
        ));
    }
    let candidate = Path::new(path);
    if !candidate.is_absolute() {
        return Err(ServiceError::new(
            "invalid_executable_path",
            "Choose an absolute path to the coding agent executable.",
            false,
        ));
    }
    let canonical = candidate.canonicalize().map_err(|_| {
        ServiceError::new(
            "invalid_executable_path",
            "The selected coding agent executable could not be found.",
            false,
        )
    })?;
    if !canonical.is_file() || !is_executable(&canonical) {
        return Err(ServiceError::new(
            "invalid_executable_path",
            "The selected file is not an executable coding agent.",
            false,
        ));
    }
    canonical.into_os_string().into_string().map_err(|_| {
        ServiceError::new(
            "invalid_executable_path",
            "The selected executable path is not supported.",
            false,
        )
    })
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;

    std::fs::metadata(path)
        .map(|metadata| metadata.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}
