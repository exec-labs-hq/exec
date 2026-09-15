use std::collections::HashSet;
use std::path::PathBuf;

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptIntegrityReport {
    pub healthy: bool,
    pub duration_ms: u64,
    pub database: DatabaseIntegrity,
    pub artifacts: ArtifactIntegrity,
    pub staging: StagingIntegrity,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseIntegrity {
    pub schema_current: bool,
    pub quick_check_failures: u64,
    pub foreign_key_violations: u64,
    pub sequence_conflicts: u64,
    pub last_sequence_mismatches: u64,
    pub canonical_identity_violations: u64,
    pub revision_violations: u64,
    pub output_disposition_mismatches: u64,
    pub content_block_violations: u64,
    pub incomplete_turns: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactIntegrity {
    pub objects: u64,
    pub referenced_objects: u64,
    pub bytes: u64,
    pub missing_files: u64,
    pub size_mismatches: u64,
    pub digest_mismatches: u64,
    pub path_mismatches: u64,
    pub files_without_rows: u64,
    pub broken_references: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagingIntegrity {
    pub active_ingests: u64,
    pub expired_ingests: u64,
    pub missing_files: u64,
    pub orphan_files: u64,
    pub old_orphan_files: u64,
}

pub struct ArtifactRecord {
    pub(super) conversation_id: String,
    pub(super) sha256: String,
    pub(super) byte_count: u64,
    pub(super) storage_path: PathBuf,
}

pub struct DatabaseSnapshot {
    pub(super) database: DatabaseIntegrity,
    pub(super) artifacts: Vec<ArtifactRecord>,
    pub(super) referenced_objects: u64,
    pub(super) broken_references: u64,
    pub(super) active_ingests: u64,
    pub(super) expired_ingests: u64,
    pub(super) staging_names: HashSet<String>,
}
