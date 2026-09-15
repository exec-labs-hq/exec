//! Internal component of workspace-review input capture.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use super::{budget, CaptureRefusal};

/// Total logical bytes currently held under the managed review root.
///
/// Metadata only: no file is opened and no content is read. Copy-on-write
/// clones are counted at their logical size, which over-reports physical use.
/// That is the safe direction for a ceiling.
pub fn managed_bytes(root: &Path) -> u64 {
    fn walk(directory: &Path, total: &mut u64) {
        let Ok(entries) = std::fs::read_dir(directory) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                walk(&entry.path(), total);
            } else if kind.is_file() {
                *total += entry.metadata().map(|meta| meta.len()).unwrap_or(0);
            }
        }
    }
    let mut total = 0;
    walk(root, &mut total);
    total
}

/// Make room for a new batch by removing finished ones, oldest first.
///
/// A running batch is never evicted: its reviewer is reading those files right
/// now, and removing them would turn a working review into an unexplained
/// failure. If the ceiling still cannot fit the request, admission refuses
/// before any reviewer starts rather than half-preparing and failing later.
pub fn reclaim_space(
    root: &Path,
    live_batches: &HashSet<String>,
    needed: u64,
) -> Result<(), CaptureRefusal> {
    if needed > budget::ROOT_BYTES {
        return Err(CaptureRefusal::DiskLimit);
    }
    let mut used = managed_bytes(root);
    if used + needed <= budget::ROOT_BYTES {
        return Ok(());
    }
    let mut candidates: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
        .filter(|entry| !live_batches.contains(&entry.file_name().to_string_lossy().to_string()))
        .filter_map(|entry| {
            let modified = entry.metadata().ok()?.modified().ok()?;
            Some((modified, entry.path()))
        })
        .collect();
    candidates.sort_by_key(|(modified, _)| *modified);

    for (_, path) in candidates {
        let freed = managed_bytes(&path);
        if std::fs::remove_dir_all(&path).is_err() {
            continue;
        }
        used = used.saturating_sub(freed);
        if used + needed <= budget::ROOT_BYTES {
            return Ok(());
        }
    }
    Err(CaptureRefusal::DiskLimit)
}
