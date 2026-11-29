//! Public DTOs and internal domain models for bring-your-own SSH hosts.

use serde::{Deserialize, Serialize};

pub const LOCAL_HOST_ID: &str = "local";
pub const SSH_HOSTS_CHANGED_EVENT: &str = "exec://ssh-hosts-changed";
pub const VIRTUAL_SSH_PREFIX: &str = "/__exec_ssh__";

pub fn default_ssh_port() -> u16 {
    22
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SshAuthMethod {
    Agent,
    IdentityFile,
    SshConfig,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SshHostState {
    Unverified,
    Verifying,
    Bootstrapping,
    Connected,
    Reconnecting,
    Disconnected,
    FingerprintChanged,
    RunnerRevoked,
    RunnerIdentityChanged,
    Revoking,
    IncompatibleVersion,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshHostCapabilities {
    #[serde(default)]
    pub sandbox_available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sandbox_profile: Option<String>,
    #[serde(default)]
    pub computer_use_opt_in: bool,
    #[serde(default)]
    pub computer_use_consent_confirmed: bool,
    #[serde(default)]
    pub computer_use_ready: bool,
    #[serde(default)]
    pub browser_ready: bool,
    #[serde(default)]
    pub studio_ready: bool,
    #[serde(default)]
    pub media_ready: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshHostSummary {
    pub id: String,
    pub label: String,
    pub hostname: String,
    pub username: String,
    pub port: u16,
    pub auth_method: SshAuthMethod,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_config_alias: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint_algorithm: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runner_instance_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runner_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enrollment_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_projects_dir: Option<String>,
    pub state: SshHostState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_connected_at_ms: Option<i64>,
    pub capabilities: SshHostCapabilities,
    #[serde(default)]
    pub pending_consent_revoke: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revocation_pending_at_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshHostsSnapshot {
    pub revision: u64,
    pub hosts: Vec<SshHostSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshHostsChangedPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigHostEntry {
    pub alias: String,
    pub hostname: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_file: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshHostsConfigListResponse {
    pub entries: Vec<SshConfigHostEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KnownHostStatus {
    Known,
    Unknown,
    Changed,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct SshHostProbeInput {
    pub hostname: String,
    pub username: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(alias = "authMethod")]
    pub auth_method: SshAuthMethod,
    #[serde(default, alias = "identityFile")]
    pub identity_file: Option<String>,
    #[serde(default, alias = "sshConfigAlias")]
    pub ssh_config_alias: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshHostProbeResult {
    pub hostname: String,
    pub resolved_hostname: String,
    pub port: u16,
    pub username: String,
    pub fingerprint: String,
    pub algorithm: String,
    pub known_host_status: KnownHostStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_fingerprint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct SshHostConnectInput {
    #[serde(default, alias = "hostId")]
    pub host_id: Option<String>,
    pub label: String,
    pub hostname: String,
    pub username: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(alias = "authMethod")]
    pub auth_method: SshAuthMethod,
    #[serde(alias = "expectedFingerprint")]
    pub expected_fingerprint: String,
    #[serde(default, alias = "acceptFingerprintChange")]
    pub accept_fingerprint_change: bool,
    #[serde(default, alias = "identityFile")]
    pub identity_file: Option<String>,
    #[serde(default, alias = "sshConfigAlias")]
    pub ssh_config_alias: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct SshHostUpdateInput {
    #[serde(alias = "hostId")]
    pub host_id: String,
    #[serde(default, alias = "expectedRevision")]
    pub expected_revision: Option<u64>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default, alias = "computerUseOptIn")]
    pub computer_use_opt_in: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostBrowseEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    #[serde(default)]
    pub is_git_repo: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostBrowseResult {
    pub path: String,
    pub parent_path: Option<String>,
    pub home_path: String,
    #[serde(default)]
    pub truncated: bool,
    pub entries: Vec<HostBrowseEntry>,
}
