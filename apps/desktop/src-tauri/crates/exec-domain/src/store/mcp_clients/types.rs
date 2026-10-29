pub use exec_mcp_protocol::external::ExternalPolicy;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClient {
    pub connection_id: String,
    pub user_id: String,
    pub organization_id: String,
    pub account_epoch: u64,
    pub label: String,
    pub client_kind: String,
    pub project_id: String,
    pub thread_id: String,
    pub workspace_path: String,
    pub policy: ExternalPolicy,
    pub grant_revision: u64,
    pub expires_at_ms: i64,
    pub revoked_at_ms: Option<i64>,
    pub created_at_ms: i64,
}

/// The daemon generates the credential, persists it in the OS credential store,
/// and passes only its SHA-256 digest into this request.
pub struct NewMcpClient {
    pub connection_id: String,
    pub credential_hash: String,
    pub user_id: String,
    pub organization_id: String,
    pub account_epoch: u64,
    pub label: String,
    pub client_kind: String,
    pub project_id: String,
    pub thread_id: String,
    pub workspace_path: String,
    pub policy: ExternalPolicy,
    pub expires_at_ms: i64,
    pub now_ms: i64,
}

pub struct OpenExternalSession {
    pub connection_id: String,
    pub credential_hash: String,
    pub user_id: String,
    pub organization_id: String,
    pub account_epoch: u64,
    pub workspace_path: String,
    pub requested_policy: ExternalPolicy,
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub struct ExternalSession {
    pub session_id: String,
    pub actor_id: String,
    pub connection_id: String,
    pub user_id: String,
    pub organization_id: String,
    pub account_epoch: u64,
    pub project_id: String,
    pub thread_id: String,
    pub workspace_path: String,
    pub policy: ExternalPolicy,
    pub grant_revision: u64,
    pub expires_at_ms: i64,
    pub run_id: Option<String>,
}
