//! Internal component of workspace-review input capture.

use std::path::PathBuf;

use crate::paths::ReviewBatchPaths;

/// The ref one batch pins its captured tree under.
///
/// A custom namespace, never `refs/heads` or `refs/tags`, so it cannot appear
/// as a branch in a person's tooling. Product code never pushes it.
pub fn review_ref_name(batch_id: &str) -> String {
    format!("refs/exec/reviews/{batch_id}")
}

/// One reviewer's working directory, as the reviewer sees it.
pub fn run_source_directory(paths: &ReviewBatchPaths, run_id: &str) -> PathBuf {
    paths.run(run_id).join(SOURCE_DIRECTORY)
}

/// The layout of one run directory, as both the export and the prompt see it.
/// Shared so a reviewer can never be told about a file the export does not
/// write under that name.
pub const SOURCE_DIRECTORY: &str = "source";
pub const PATCH_FILE: &str = "changes.patch";
pub const METADATA_FILE: &str = "review-input.json";
pub const PREVIOUS_FINDINGS_FILE: &str = "previous-findings.json";
