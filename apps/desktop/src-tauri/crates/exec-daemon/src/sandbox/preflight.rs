//! Fail-closed Rootless Podman preflight checks for `SandboxPerRun`.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use exec_domain::common::bounded_command::run_bounded;
use exec_domain::loops::settings::DEFAULT_SANDBOX_PROFILE;

const LEGACY_UBUNTU24_PROFILE: &str = "exec-sandbox-ubuntu24:v1";
const DEFAULT_LOCAL_IMAGE: &str = "localhost/exec-sandbox-ubuntu24:v1";
const APPROVED_IMAGE_ENV: &str = "EXEC_SANDBOX_IMAGE_ID";
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_PROBE_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SandboxError {
    Unavailable(String),
    Execution(String),
}

impl SandboxError {
    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self::Unavailable(reason.into())
    }

    pub fn code_and_detail(&self) -> String {
        match self {
            Self::Unavailable(reason) => format!("sandbox_unavailable: {reason}"),
            Self::Execution(reason) => format!("sandbox_failed: {reason}"),
        }
    }
}

impl std::fmt::Display for SandboxError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.code_and_detail())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedSandboxImage {
    id: String,
}

impl VerifiedSandboxImage {
    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn digest(&self) -> String {
        format!("sha256:{}", self.id)
    }
}

pub trait PreflightProbe: Send + Sync {
    fn podman_info_json(&self) -> Result<String, String>;
    fn host_subids_configured(&self) -> bool;
    fn inspect_image_id(&self, image_ref: &str) -> Result<String, String>;
}

pub struct SystemPodmanProbe;

impl PreflightProbe for SystemPodmanProbe {
    fn podman_info_json(&self) -> Result<String, String> {
        let mut cmd = Command::new("podman");
        cmd.args(["info", "--format", "json"]);
        let out = run_bounded(cmd, PROBE_TIMEOUT, MAX_PROBE_BYTES)
            .map_err(|_| "podman binary is not installed".to_string())?;
        if !out.is_success() {
            return Err("podman info exited unsuccessfully".into());
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }

    fn host_subids_configured(&self) -> bool {
        let has_nonempty = |p: &str| {
            std::fs::read_to_string(Path::new(p))
                .map(|s| {
                    s.lines()
                        .any(|l| !l.trim().is_empty() && !l.trim_start().starts_with('#'))
                })
                .unwrap_or(false)
        };
        has_nonempty("/etc/subuid") && has_nonempty("/etc/subgid")
    }

    fn inspect_image_id(&self, image_ref: &str) -> Result<String, String> {
        let mut cmd = Command::new("podman");
        cmd.args(["image", "inspect", "--format", "{{.Id}}", image_ref]);
        let out = run_bounded(cmd, PROBE_TIMEOUT, MAX_PROBE_BYTES)
            .map_err(|_| "podman image inspect failed to launch".to_string())?;
        if !out.is_success() {
            return Err("the approved sandbox image is not present in local Podman storage".into());
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    }
}

fn full_image_id(value: &str) -> Option<&str> {
    let value = value.trim();
    let id = value.strip_prefix("sha256:").unwrap_or(value);
    (id.len() == 64
        && id
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
    .then_some(id)
}

pub fn verify(profile: &str) -> Result<VerifiedSandboxImage, SandboxError> {
    let approved = std::env::var_os(APPROVED_IMAGE_ENV);
    // A set but non-Unicode value is an invalid pin.
    let approved = approved
        .as_deref()
        .map(|value| value.to_str().unwrap_or_default());
    verify_with_probe(profile, approved, &SystemPodmanProbe)
}

pub fn verify_with_probe(
    profile: &str,
    approved: Option<&str>,
    probe: &dyn PreflightProbe,
) -> Result<VerifiedSandboxImage, SandboxError> {
    if !matches!(
        profile.trim(),
        "" | DEFAULT_SANDBOX_PROFILE | LEGACY_UBUNTU24_PROFILE
    ) {
        return Err(SandboxError::unavailable("unsupported sandbox profile"));
    }
    let raw_info = probe
        .podman_info_json()
        .map_err(SandboxError::unavailable)?;
    let info: serde_json::Value = serde_json::from_str(&raw_info)
        .map_err(|_| SandboxError::unavailable("podman info returned invalid JSON"))?;
    let rootless = info
        .pointer("/host/security/rootless")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if !rootless {
        return Err(SandboxError::unavailable(
            "podman must run in rootless mode",
        ));
    }
    let has_info_mappings = info
        .pointer("/host/idMappings/uidmap")
        .and_then(serde_json::Value::as_array)
        .is_some_and(|a| !a.is_empty())
        && info
            .pointer("/host/idMappings/gidmap")
            .and_then(serde_json::Value::as_array)
            .is_some_and(|a| !a.is_empty());
    if !has_info_mappings && !probe.host_subids_configured() {
        return Err(SandboxError::unavailable(
            "subuid and subgid ranges are missing",
        ));
    }
    let expected = approved
        .map(|value| {
            full_image_id(value).ok_or_else(|| {
                SandboxError::unavailable("EXEC_SANDBOX_IMAGE_ID must be a full SHA-256 image ID")
            })
        })
        .transpose()?;
    let raw_id = probe
        .inspect_image_id(expected.unwrap_or(DEFAULT_LOCAL_IMAGE))
        .map_err(SandboxError::unavailable)?;
    let id = full_image_id(&raw_id).ok_or_else(|| {
        SandboxError::unavailable("Podman did not return a full sandbox image ID")
    })?;
    if expected.is_some_and(|expected| expected != id) {
        return Err(SandboxError::unavailable(
            "Podman did not return the approved sandbox image ID",
        ));
    }
    Ok(VerifiedSandboxImage { id: id.to_owned() })
}
