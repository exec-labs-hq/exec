//! Artifact manifest (`artifact.json`) and version history (`versions.json`) contract.
use serde::{Deserialize, Serialize};

pub const MANIFEST_FILE: &str = "artifact.json";
pub const VERSIONS_FILE: &str = "versions.json";
pub const MAX_MANIFEST_BYTES: usize = 1024 * 1024;
/// 50 versions of 64 paths at 256 bytes each is about 0.8 MiB; leave headroom for summaries.
pub const MAX_VERSIONS_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactManifest {
    pub schema: u32,
    pub id: String,
    pub title: String,
    pub slug: String,
    pub entry: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub current_version: u32,
    pub files: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactVersionRecord {
    pub id: String,
    pub number: u32,
    pub created_at: String,
    pub summary: Vec<String>,
    pub entry: String,
    pub files: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactVersionsLog {
    pub versions: Vec<ArtifactVersionRecord>,
}

pub fn is_valid_artifact_id(value: &str) -> bool {
    value.len() <= 128
        && value.strip_prefix("art_").is_some_and(|tail| {
            !tail.is_empty()
                && tail.bytes().all(|byte| {
                    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || byte == b'-'
                })
        })
}

/// The checks every reader applies after a successful parse.
pub fn manifest_is_valid(manifest: &ArtifactManifest) -> bool {
    manifest.schema == 1
        && is_valid_artifact_id(&manifest.id)
        && !manifest.title.trim().is_empty()
        && manifest.title.chars().count() <= 256
}

/// Persisted version ids are untrusted repository input.
pub fn version_id_number(value: &str) -> Option<u32> {
    value
        .strip_prefix('v')
        .and_then(|tail| tail.parse::<u32>().ok())
        .filter(|number| *number > 0 && value == format!("v{number}"))
}

pub fn versions_log_is_valid(log: &ArtifactVersionsLog) -> bool {
    log.versions.iter().all(|record| {
        version_id_number(&record.id).is_some() && record.id == format!("v{}", record.number)
    })
}
