use std::path::PathBuf;

pub const MAX_ARTIFACT_BYTES: u64 = 1024 * 1024 * 1024;
pub const MAX_ARTIFACT_RANGE_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtifactWriteGrant {
    pub ingest_id: String,
    pub capability_token: String,
    pub capability_token_hash: String,
    pub staging_name: String,
    pub staging_path: PathBuf,
    pub maximum_bytes: u64,
    pub expires_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FinalizedArtifact {
    pub artifact: StoredArtifact,
    pub complete: bool,
}

pub struct FinalizeStagingRequest<'a> {
    pub staging_name: &'a str,
    pub capability_token: &'a str,
    pub expected_token_hash: &'a str,
    pub declared_bytes: u64,
    pub declared_sha256: &'a str,
    pub maximum_bytes: u64,
    pub now: i64,
    pub expires_at: i64,
}

pub struct NewArtifactIngest<'a> {
    pub id: &'a str,
    pub user_id: &'a str,
    pub conversation_id: &'a str,
    pub turn_id: &'a str,
    pub owner_canonical_key: &'a str,
    pub artifact_stream_key: &'a str,
    pub block_key: &'a str,
    pub ordinal: i64,
    pub content_model_version: i64,
    pub semantic_type: &'a str,
    pub label: Option<&'a str>,
    pub revision: i64,
    pub capability_token_hash: &'a str,
    pub staging_name: &'a str,
    pub media_type: &'a str,
    pub relation: Option<&'a str>,
    pub maximum_bytes: u64,
    pub expires_at: i64,
    pub now: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtifactIngestRecord {
    pub id: String,
    pub user_id: String,
    pub conversation_id: String,
    pub turn_id: String,
    pub owner_canonical_key: String,
    pub artifact_stream_key: String,
    pub block_key: String,
    pub ordinal: i64,
    pub content_model_version: i64,
    pub semantic_type: String,
    pub label: Option<String>,
    pub revision: i64,
    pub capability_token_hash: String,
    pub staging_name: String,
    pub media_type: String,
    pub relation: Option<String>,
    pub maximum_bytes: u64,
    pub expires_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FinalizedArtifactIngest {
    pub turn_id: String,
    pub owner_canonical_key: String,
    pub block_key: String,
    pub ordinal: i64,
    pub content_model_version: i64,
    pub semantic_type: String,
    pub label: Option<String>,
    pub revision: i64,
    pub media_type: String,
    pub relation: Option<String>,
    pub maximum_bytes: i64,
    pub artifact_id: String,
    pub byte_count: i64,
    pub complete: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtifactReadIdentity {
    pub conversation_id: String,
    pub sha256: String,
    pub byte_count: u64,
    pub storage_path: PathBuf,
    pub media_type: String,
}

/// One immutable artifact written beneath the configured root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredArtifact {
    pub sha256: String,
    pub byte_count: u64,
    pub storage_path: PathBuf,
}

pub struct StagingDiagnosticEntry {
    pub name: String,
    pub modified_at: i64,
    pub recognized: bool,
}

/// Filesystem half of the local artifact store.
#[derive(Debug, Clone)]
pub struct ArtifactStore {
    pub(super) root: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemArtifactSummary {
    pub artifact_id: String,
    pub byte_count: u64,
    pub media_type: String,
    pub storage_path: String,
}
