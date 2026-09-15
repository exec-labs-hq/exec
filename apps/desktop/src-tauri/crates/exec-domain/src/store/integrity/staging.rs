use std::collections::HashSet;

use super::super::artifacts::ArtifactStore;
use super::StagingIntegrity;

pub fn inspect_staging(
    store: &ArtifactStore,
    active_ingests: u64,
    expired_ingests: u64,
    expected: &HashSet<String>,
    now: i64,
) -> Result<StagingIntegrity, String> {
    let entries = store.staging_entries_for_diagnostics()?;
    let available: HashSet<&str> = entries
        .iter()
        .filter(|entry| entry.recognized)
        .map(|entry| entry.name.as_str())
        .collect();
    let missing_files = expected
        .iter()
        .filter(|name| !available.contains(name.as_str()))
        .count() as u64;
    let mut orphan_files = 0;
    let mut old_orphan_files = 0;
    for entry in entries {
        if entry.recognized && expected.contains(&entry.name) {
            continue;
        }
        orphan_files += 1;
        if entry.modified_at <= now.saturating_sub(20 * 60) {
            old_orphan_files += 1;
        }
    }
    Ok(StagingIntegrity {
        active_ingests,
        expired_ingests,
        missing_files,
        orphan_files,
        old_orphan_files,
    })
}
