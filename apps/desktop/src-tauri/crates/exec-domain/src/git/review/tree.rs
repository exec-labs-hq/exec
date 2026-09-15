use std::path::Path;

use crate::operation::policy;
use crate::reliability::ServiceError;

use super::super::*;
use super::REVIEW_OUTPUT_LIMIT;

pub fn parse_tree_entries(listing: &str) -> Vec<TreeEntry> {
    listing
        .split_terminator('\0')
        .filter_map(|record| {
            // `<mode> SP <type> SP <oid> SP* <size> TAB <path>`
            let (metadata, path) = record.split_once('\t')?;
            let mut fields = metadata.split_whitespace();
            let mode = fields.next()?.to_string();
            let _kind = fields.next()?;
            let _oid = fields.next()?;
            // Non-blob entries report `-` rather than a byte count.
            let size = fields
                .next()
                .and_then(|value| value.parse().ok())
                .unwrap_or(0);
            Some(TreeEntry {
                mode,
                size,
                path: path.to_string(),
            })
        })
        .collect()
}

/// List every blob in a captured tree with its size.
///
/// Used before exporting anything, so an input that exceeds the review budget
/// is refused without first writing the bytes the budget exists to prevent.
pub async fn tree_entries(
    worktree: &Path,
    tree_oid: &str,
) -> Result<Vec<TreeEntry>, ReviewCaptureError> {
    let listing = git_spec(
        worktree,
        vec![
            "ls-tree".into(),
            "-r".into(),
            "--long".into(),
            "-z".into(),
            tree_oid.into(),
        ],
        None,
        policy::REVIEW_CAPTURE,
        REVIEW_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    if listing.stdout_truncated {
        return Err(ReviewCaptureError::Git(ServiceError::new(
            "review_input_too_large",
            "These changes are too large for AI review.",
            false,
        )));
    }
    Ok(parse_tree_entries(&listing.stdout))
}
