//! Artifact manifest (`artifact.json`) and version history (`versions.json` in `.exec/artifacts/<slug>/`).
use std::path::Path;

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::files::{directory, invalid, read_bytes, unavailable, write_checked_file};

pub(crate) const MANIFEST_FILE: &str = "artifact.json";
pub(crate) const VERSIONS_FILE: &str = "versions.json";
const MAX_MANIFEST_BYTES: usize = 1024 * 1024;
/// 50 versions of 64 paths at 256 bytes each is about 0.8 MiB; leave headroom for summaries.
const MAX_VERSIONS_BYTES: usize = 2 * 1024 * 1024;
const MAX_SUMMARY_LINES: usize = 8;
const MAX_SUMMARY_LINE_CHARS: usize = 200;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtifactManifest {
    pub(crate) schema: u32,
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) slug: String,
    pub(crate) entry: Option<String>,
    pub(crate) created_at: String,
    pub(crate) updated_at: String,
    pub(crate) current_version: u32,
    pub(crate) files: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtifactVersionRecord {
    pub(crate) id: String,
    pub(crate) number: u32,
    pub(crate) created_at: String,
    pub(crate) summary: Vec<String>,
    pub(crate) entry: String,
    pub(crate) files: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtifactVersionsLog {
    pub(crate) versions: Vec<ArtifactVersionRecord>,
}

pub(crate) fn is_valid_artifact_id(value: &str) -> bool {
    value.len() <= 128
        && value.strip_prefix("art_").is_some_and(|tail| {
            !tail.is_empty()
                && tail.bytes().all(|byte| {
                    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || byte == b'-'
                })
        })
}

pub(crate) fn new_artifact_id() -> String {
    format!("art_{}", uuid::Uuid::new_v4())
}

pub(crate) fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339()
}

pub(crate) fn read_manifest(dir: &Path) -> Result<ArtifactManifest, ServiceError> {
    let bytes = read_bytes(dir, Path::new(MANIFEST_FILE), MAX_MANIFEST_BYTES)?;
    let manifest: ArtifactManifest =
        serde_json::from_slice(&bytes).map_err(|_| invalid("Invalid artifact manifest."))?;
    if manifest.schema != 1
        || !is_valid_artifact_id(&manifest.id)
        || manifest.title.trim().is_empty()
        || manifest.title.chars().count() > 256
    {
        return Err(invalid("Artifact manifest failed validation."));
    }
    Ok(manifest)
}

pub(crate) fn write_manifest(dir: &Path, manifest: &ArtifactManifest) -> Result<(), ServiceError> {
    let bytes = serde_json::to_vec_pretty(manifest).map_err(|_| unavailable())?;
    write_checked_file(dir, Path::new(MANIFEST_FILE), &bytes)
}

pub(crate) fn read_versions(wiring_dir: &Path) -> Result<ArtifactVersionsLog, ServiceError> {
    let path = wiring_dir.join(VERSIONS_FILE);
    if !path.exists() {
        return Ok(ArtifactVersionsLog::default());
    }
    read_versions_required(wiring_dir)
}

/// Destructive empty-draft decisions require a readable history file, including when it is empty.
pub(crate) fn read_versions_required(
    wiring_dir: &Path,
) -> Result<ArtifactVersionsLog, ServiceError> {
    let bytes = read_bytes(wiring_dir, Path::new(VERSIONS_FILE), MAX_VERSIONS_BYTES)?;
    let log: ArtifactVersionsLog =
        serde_json::from_slice(&bytes).map_err(|_| invalid("Invalid artifact versions log."))?;
    for record in &log.versions {
        validate_version_id(&record.id)?;
        if record.id != format!("v{}", record.number) {
            return Err(invalid("Invalid artifact version number."));
        }
    }
    Ok(log)
}

/// Persisted IDs are untrusted repository input, including on cleanup paths.
fn validate_version_id(value: &str) -> Result<(), ServiceError> {
    let number = value
        .strip_prefix('v')
        .and_then(|tail| tail.parse::<u32>().ok());
    if !number.is_some_and(|number| number > 0 && value == format!("v{number}")) {
        return Err(invalid("Invalid artifact version id."));
    }
    Ok(())
}

pub(crate) fn write_versions(
    wiring_dir: &Path,
    log: &ArtifactVersionsLog,
) -> Result<(), ServiceError> {
    let bytes = serde_json::to_vec_pretty(log).map_err(|_| unavailable())?;
    write_checked_file(wiring_dir, Path::new(VERSIONS_FILE), &bytes)
}

/// Turns free-form summary text into bounded history lines, with a default for blank input.
pub(crate) fn summary_lines(raw: Option<&str>, number: u32) -> Vec<String> {
    let lines: Vec<String> = raw
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .take(MAX_SUMMARY_LINES)
        .map(|line| line.chars().take(MAX_SUMMARY_LINE_CHARS).collect())
        .collect();
    if !lines.is_empty() {
        return lines;
    }
    vec![if number == 1 {
        "Initial version".to_owned()
    } else {
        format!("Version {number}")
    }]
}

/// The immutable snapshot folder for one version.
pub(crate) fn version_dir(
    wiring_dir: &Path,
    version_id: &str,
) -> Result<std::path::PathBuf, ServiceError> {
    validate_version_id(version_id)?;
    directory(&wiring_dir.join("versions").join(version_id), false)
}
