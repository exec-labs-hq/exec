use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RepositorySharingMode {
    LocalOnly,
    ShareForImprovement,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositorySharingStatus {
    pub repository_id: String,
    pub mode: RepositorySharingMode,
    pub policy_id: Option<String>,
    pub effective_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionEnvelope {
    pub schema_version: u8,
    pub installation_id: String,
    pub repository_id: String,
    pub thread_id: String,
    pub conversation_id: String,
    pub item_id: String,
    pub sequence: i64,
    pub source: String,
    pub kind: String,
    pub content_origin: String,
    pub rights_basis: String,
    pub text_content: String,
    pub content_sha256: String,
    pub policy_snapshot_id: String,
    pub policy_version: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingCollectionUpload {
    pub outbox_id: String,
    pub payload_sha256: String,
    pub envelope: CollectionEnvelope,
}

/// Minimal authenticated-ingestion boundary.
///
/// A production HTTP client can implement this trait without teaching SQLite
/// or the ledger about transport details. Tests use a deterministic fake.
pub trait CollectionIngestionClient {
    fn submit(&self, upload: &PendingCollectionUpload) -> Result<String, String>;
}
