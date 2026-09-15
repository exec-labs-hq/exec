use std::collections::HashMap;
use std::path::Path;

use crate::operation::policy;
use crate::reliability::ServiceError;

use super::super::status::parse_numstat;
use super::super::*;
use super::REVIEW_OUTPUT_LIMIT;

/// Parse `git diff --raw -z`, which carries file modes alongside status.
///
/// The raw format is used instead of `--name-status` precisely because of those
/// modes: `160000` is the only reliable way to notice a changed submodule.
pub fn parse_raw_diff(raw: &str, counts: &HashMap<String, (u64, u64)>) -> ReviewRange {
    let mut changes = Vec::new();
    let mut touches_submodule = false;
    let mut records = raw.split_terminator('\0');
    while let Some(metadata) = records.next() {
        // `:<srcmode> <dstmode> <srcsha> <dstsha> <status>`
        let Some(metadata) = metadata.strip_prefix(':') else {
            continue;
        };
        let fields: Vec<&str> = metadata.split_whitespace().collect();
        let [source_mode, destination_mode, _source_oid, _destination_oid, code] = fields[..]
        else {
            continue;
        };
        let Some(path) = records.next() else {
            break;
        };
        let status = match code.chars().next().unwrap_or('M') {
            'A' => 'A',
            'D' => 'D',
            'R' => 'R',
            'C' => 'R',
            _ => 'M',
        };
        // A rename or copy puts the source in this record and the destination
        // in the next one; the destination is the identity everything else uses.
        let (path, previous_path) = if matches!(code.chars().next(), Some('R') | Some('C')) {
            match records.next() {
                Some(destination) => (destination.to_string(), Some(path.to_string())),
                None => break,
            }
        } else {
            (path.to_string(), None)
        };
        if source_mode == "160000" || destination_mode == "160000" {
            touches_submodule = true;
        }
        let (additions, deletions) = counts.get(&path).copied().unwrap_or((0, 0));
        changes.push(ChangeEntry {
            path,
            previous_path,
            status,
            additions,
            deletions,
        });
    }
    changes.sort_by(|left, right| left.path.cmp(&right.path));
    ReviewRange {
        changes,
        touches_submodule,
    }
}

/// Describe the reviewed range: merge base to captured tree.
///
/// Committed branch work and current saved worktree work are reviewed together,
/// which is what a person means by "review my changes" on a task branch.
pub async fn review_range(
    worktree: &Path,
    merge_base: &str,
    tree_oid: &str,
) -> Result<ReviewRange, ReviewCaptureError> {
    let raw = git_spec(
        worktree,
        vec![
            "diff".into(),
            "--raw".into(),
            "-z".into(),
            merge_base.into(),
            tree_oid.into(),
        ],
        None,
        policy::REVIEW_CAPTURE,
        REVIEW_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    let numstat = git_spec(
        worktree,
        vec![
            "diff".into(),
            "--numstat".into(),
            "-z".into(),
            merge_base.into(),
            tree_oid.into(),
        ],
        None,
        policy::REVIEW_CAPTURE,
        REVIEW_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    Ok(parse_raw_diff(&raw.stdout, &parse_numstat(&numstat.stdout)))
}

/// Read one file's exact before and after text from a captured review range.
///
/// Callers provide a path obtained from a validated stored comment, but the
/// range lookup remains authoritative: a comment cannot ask Git to read a path
/// that was not part of this batch. `None` is a normal unavailable state for a
/// retained comment whose source object has since been removed.
pub async fn review_file_diff(
    worktree: &Path,
    merge_base: &str,
    tree_oid: &str,
    comment_path: &str,
) -> Result<Option<ReviewFileDiff>, ReviewCaptureError> {
    let relative = safe_relative_path(comment_path)?;
    let range = review_range(worktree, merge_base, tree_oid).await?;
    let Some(change) = range
        .changes
        .into_iter()
        .find(|change| change.path == relative.to_string_lossy())
    else {
        return Ok(None);
    };

    let original_path = change.previous_path.as_deref().unwrap_or(&change.path);
    let original = if change.status == 'A' {
        Some(String::new())
    } else {
        file_at_spec(worktree, format!("{merge_base}:{original_path}")).await?
    };
    let modified = if change.status == 'D' {
        Some(String::new())
    } else {
        file_at_spec(worktree, format!("{tree_oid}:{}", change.path)).await?
    };
    match (original, modified) {
        (Some(original), Some(modified)) => Ok(Some(ReviewFileDiff {
            change,
            original,
            modified,
        })),
        _ => Ok(None),
    }
}

/// The reviewed range as one binary-safe patch.
///
/// `--binary` keeps the patch textual - binary blobs become base85 literals -
/// so it can be handed to a reviewer as a file without a second encoding step.
/// Truncation is reported rather than silently accepted: half a patch is a
/// review of something that never existed.
pub async fn review_patch(
    worktree: &Path,
    merge_base: &str,
    tree_oid: &str,
) -> Result<String, ReviewCaptureError> {
    let patch = git_spec(
        worktree,
        vec![
            "-c".into(),
            "core.quotepath=true".into(),
            "diff".into(),
            "--binary".into(),
            "--no-color".into(),
            merge_base.into(),
            tree_oid.into(),
        ],
        None,
        policy::REVIEW_CAPTURE,
        REVIEW_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    if patch.stdout_truncated {
        return Err(ReviewCaptureError::Git(ServiceError::new(
            "review_input_too_large",
            "These changes are too large for AI review.",
            false,
        )));
    }
    Ok(patch.stdout)
}
