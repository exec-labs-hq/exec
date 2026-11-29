//! Stored SSH host model, input validators, and private `0600` atomic file helpers.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use exec_domain::reliability::ServiceError;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

use super::qualify::is_valid_ssh_host_id;
use super::types::{
    SshAuthMethod, SshHostCapabilities, SshHostState, SshHostSummary, LOCAL_HOST_ID,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredSshHost {
    pub id: String,
    pub owner_user_id: String,
    pub label: String,
    pub hostname: String,
    pub username: String,
    pub port: u16,
    pub auth_method: SshAuthMethod,
    #[serde(default)]
    pub identity_file: Option<String>,
    #[serde(default)]
    pub ssh_config_alias: Option<String>,
    #[serde(default)]
    pub fingerprint: Option<String>,
    #[serde(default)]
    pub fingerprint_algorithm: Option<String>,
    #[serde(default)]
    pub host_public_key_line: Option<String>,
    #[serde(default)]
    pub runner_instance_id: Option<String>,
    #[serde(default)]
    pub runner_public_key: Option<String>,
    #[serde(default)]
    pub runner_version: Option<String>,
    #[serde(default)]
    pub enrollment_id: Option<String>,
    #[serde(default)]
    pub default_projects_dir: Option<String>,
    #[serde(default)]
    pub last_connected_at_ms: Option<i64>,
    #[serde(default)]
    pub capabilities: SshHostCapabilities,
    #[serde(default)]
    pub pending_consent_revoke: bool,
    #[serde(default)]
    pub revocation_pending_at_ms: Option<i64>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

impl StoredSshHost {
    pub fn new_unverified(
        id: String,
        owner_user_id: String,
        label: String,
        ep: &super::endpoint::ValidatedEndpoint,
        auth_method: SshAuthMethod,
        identity_file: Option<String>,
        now_ms: i64,
    ) -> Self {
        Self {
            id,
            owner_user_id,
            label,
            hostname: ep.hostname.clone(),
            username: ep.username.clone(),
            port: ep.port,
            auth_method,
            identity_file,
            ssh_config_alias: ep.ssh_config_alias.clone(),
            fingerprint: None,
            fingerprint_algorithm: None,
            host_public_key_line: None,
            runner_instance_id: None,
            runner_public_key: None,
            runner_version: None,
            enrollment_id: None,
            default_projects_dir: Some(format!("/home/{}/exec", ep.username)),
            last_connected_at_ms: None,
            capabilities: SshHostCapabilities::default(),
            pending_consent_revoke: false,
            revocation_pending_at_ms: None,
            created_at_ms: now_ms,
            updated_at_ms: now_ms,
        }
    }

    pub fn normalized_endpoint_key(&self) -> String {
        endpoint_key(
            &self.username,
            &self.hostname,
            self.port,
            self.ssh_config_alias.as_deref(),
        )
    }

    pub fn to_summary(
        &self,
        state: SshHostState,
        status_message: Option<String>,
    ) -> SshHostSummary {
        SshHostSummary {
            id: self.id.clone(),
            label: self.label.clone(),
            hostname: self.hostname.clone(),
            username: self.username.clone(),
            port: self.port,
            auth_method: self.auth_method,
            identity_file: self.identity_file.clone(),
            ssh_config_alias: self.ssh_config_alias.clone(),
            fingerprint: self.fingerprint.clone(),
            fingerprint_algorithm: self.fingerprint_algorithm.clone(),
            runner_instance_id: self.runner_instance_id.clone(),
            runner_version: self.runner_version.clone(),
            enrollment_id: self.enrollment_id.clone(),
            default_projects_dir: self.default_projects_dir.clone(),
            state: if self.revocation_pending_at_ms.is_some() {
                SshHostState::Revoking
            } else {
                state
            },
            status_message,
            revocation_pending_at_ms: self.revocation_pending_at_ms,
            last_connected_at_ms: self.last_connected_at_ms,
            capabilities: self.capabilities.clone(),
            pending_consent_revoke: self.pending_consent_revoke,
        }
    }
}

pub fn validate_requested_host_id(host_id: &str) -> Result<(), ServiceError> {
    if host_id == LOCAL_HOST_ID || !is_valid_ssh_host_id(host_id) {
        return Err(ServiceError::new(
            "invalid_host_id",
            "Choose a valid SSH host.",
            false,
        ));
    }
    Ok(())
}

pub fn validate_label(raw: &str) -> Result<String, ServiceError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 80 || trimmed.chars().any(char::is_control) {
        return Err(ServiceError::new(
            "invalid_ssh_label",
            "Enter a host name up to 80 characters.",
            false,
        ));
    }
    Ok(trimmed.to_owned())
}

pub fn validate_identity_file(
    method: SshAuthMethod,
    raw: Option<&str>,
    home_root: &Path,
) -> Result<Option<String>, ServiceError> {
    if method != SshAuthMethod::IdentityFile {
        return match raw.map(str::trim).filter(|s| !s.is_empty()) {
            Some(val) => validate_ssh_key_path(val, home_root).map(Some),
            None => Ok(None),
        };
    }
    let val = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ServiceError::new(
                "invalid_identity_file",
                "Choose an SSH key file inside ~/.ssh.",
                false,
            )
        })?;
    validate_ssh_key_path(val, home_root).map(Some)
}

pub fn validate_ssh_key_path(raw: &str, home_root: &Path) -> Result<String, ServiceError> {
    if raw.starts_with('-')
        || raw.len() > 512
        || raw.contains("-----BEGIN")
        || raw.chars().any(char::is_control)
    {
        return Err(ServiceError::new(
            "invalid_identity_file",
            "Choose an SSH key file path inside ~/.ssh, never raw key contents.",
            false,
        ));
    }
    let resolved = match raw.strip_prefix("~/") {
        Some(rest) => home_root.join(rest),
        None => PathBuf::from(raw),
    };
    if !resolved.is_absolute()
        || resolved
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
        || !resolved.starts_with(home_root.join(".ssh"))
    {
        return Err(ServiceError::new(
            "invalid_identity_file",
            "SSH identity files must live under ~/.ssh.",
            false,
        ));
    }
    Ok(resolved.to_string_lossy().into_owned())
}

pub fn endpoint_key(user: &str, host: &str, port: u16, alias: Option<&str>) -> String {
    match alias.filter(|a| !a.is_empty()) {
        Some(alias) => format!("alias:{}", alias.to_ascii_lowercase()),
        None => format!(
            "{}@{}:{}",
            user.trim(),
            host.trim().to_ascii_lowercase(),
            port
        ),
    }
}

pub fn mint_ssh_host_id(existing: &[StoredSshHost]) -> Result<String, ServiceError> {
    let rng = SystemRandom::new();
    for _ in 0..16 {
        let mut bytes = [0u8; 8];
        rng.fill(&mut bytes).map_err(|_| ServiceError::internal())?;
        let mut hex = String::with_capacity(20);
        hex.push_str("ssh_");
        for b in bytes {
            use std::fmt::Write as _;
            let _ = write!(&mut hex, "{b:02x}");
        }
        if !existing.iter().any(|h| h.id == hex) {
            return Ok(hex);
        }
    }
    Err(ServiceError::internal())
}

pub(crate) fn ensure_private_dir(dir: &Path) -> Result<(), ServiceError> {
    fs::create_dir_all(dir).map_err(|_| ServiceError::internal())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

pub(crate) fn write_private_atomic(path: &Path, bytes: &[u8]) -> Result<(), ServiceError> {
    let parent = path.parent().ok_or_else(ServiceError::internal)?;
    ensure_private_dir(parent)?;
    let tmp = parent.join(format!(".ssh-hosts-{}.tmp", uuid::Uuid::new_v4()));
    let write_res = (|| -> Result<(), std::io::Error> {
        let mut opts = OpenOptions::new();
        opts.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600).custom_flags(libc::O_NOFOLLOW);
        }
        let mut file = opts.open(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if write_res.is_err() {
        let _ = fs::remove_file(&tmp);
        return Err(ServiceError::new(
            "ssh_catalog_write_failed",
            "Exec could not save SSH host settings.",
            true,
        ));
    }
    Ok(())
}
