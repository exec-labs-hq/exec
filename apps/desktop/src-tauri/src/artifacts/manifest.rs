//! Artifact manifest (`artifact.json`) and version history (`versions.json` in `.exec/artifacts/<slug>/`).
use std::path::Path;

use exec_domain::reliability::ServiceError;

use super::files::{directory, invalid, read_bytes, unavailable, write_checked_file};

use exec_domain::manifests::artifact::{
    manifest_is_valid, version_id_number, versions_log_is_valid, MAX_MANIFEST_BYTES,
    MAX_VERSIONS_BYTES,
};
pub(crate) use exec_domain::manifests::artifact::{
    ArtifactManifest, ArtifactVersionRecord, ArtifactVersionsLog, MANIFEST_FILE, VERSIONS_FILE,
};
const MAX_SUMMARY_LINES: usize = 8;
const MAX_SUMMARY_LINE_CHARS: usize = 200;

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
    if !manifest_is_valid(&manifest) {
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
    if !versions_log_is_valid(&log) {
        return Err(invalid("Invalid artifact version number."));
    }
    Ok(log)
}

/// Persisted IDs are untrusted repository input, including on cleanup paths.
fn validate_version_id(value: &str) -> Result<(), ServiceError> {
    if version_id_number(value).is_none() {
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
