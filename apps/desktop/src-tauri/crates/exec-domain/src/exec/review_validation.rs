//! Strict validation of untrusted AI-review output.

use super::*;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawAIReview {
    schema_version: u8,
    plan_revision_id: String,
    plan_digest: String,
    harness_id: String,
    model_id: String,
    verdict: String,
    comments: Vec<RawAIReviewComment>,
    #[serde(default)]
    suggested_fixes: Vec<RawSuggestedFix>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawAIReviewComment {
    id: Option<String>,
    section: String,
    selection: String,
    severity: String,
    body: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawSuggestedFix {
    comment_id: String,
    note: String,
}

pub fn valid_bounded_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '_' || character == '-'
        })
}

pub fn reviews_dir(root: &Path, slug: &str, create: bool) -> io::Result<PathBuf> {
    let directory = root
        .join(".exec")
        .join(GOALS_DIR)
        .join(slug)
        .join("reviews");
    if create {
        fs::create_dir_all(&directory)?;
    }
    let metadata = fs::symlink_metadata(&directory)?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "review location is not a directory",
        ));
    }
    if fs::canonicalize(&directory)? != directory {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "review location contains a symbolic link",
        ));
    }
    Ok(directory)
}

pub fn read_bounded(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() || metadata.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file is not a bounded regular file",
        ));
    }
    let file = File::open(path)?;
    // The stat above described a path, not this handle. Between the two calls the
    // name could have been replaced with a symlink or a device, so re-check the
    // open handle itself and confirm it is the same object we approved.
    let opened = file.metadata()?;
    if !opened.is_file() || opened.len() > limit || !same_object(&metadata, &opened) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file changed identity while it was being opened",
        ));
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file exceeds limit",
        ));
    }
    Ok(bytes)
}

/// Whether two stat results describe the same filesystem object.
#[cfg(unix)]
pub fn same_object(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

/// Without inode identity the size and file-type checks above are all we have.
#[cfg(not(unix))]
pub fn same_object(_a: &fs::Metadata, _b: &fs::Metadata) -> bool {
    true
}

pub fn validate_ai_review(
    bytes: &[u8],
    expected_revision: &str,
    expected_digest: &str,
    expected_harness: &str,
    expected_model: &str,
) -> Result<(String, Vec<AIReviewCommentPayload>), &'static str> {
    validate_ai_review_within(
        bytes,
        expected_revision,
        expected_digest,
        expected_harness,
        expected_model,
        MAX_AI_REVIEW_COMMENTS,
    )
}

/// Validate one reviewer's output against the exact input it was given.
///
/// `comment_limit` is the run's own allotment, not the batch ceiling. A batch of
/// three reviewers divides 200 comments between them before any of them starts,
/// so a reviewer that returns more than its share is refused here rather than
/// being allowed to consume the budget its peers were promised. A single-run
/// batch is simply the case where the allotment equals the ceiling.
pub fn validate_ai_review_within(
    bytes: &[u8],
    expected_revision: &str,
    expected_digest: &str,
    expected_harness: &str,
    expected_model: &str,
    comment_limit: usize,
) -> Result<(String, Vec<AIReviewCommentPayload>), &'static str> {
    let review: RawAIReview = serde_json::from_slice(bytes).map_err(|_| "parse_error")?;
    if review.schema_version != 1 {
        return Err("unsupported_schema");
    }
    if review.plan_revision_id != expected_revision || review.plan_digest != expected_digest {
        return Err("stale_revision");
    }
    if review.harness_id != expected_harness || review.model_id != expected_model {
        return Err("identity_mismatch");
    }
    if !matches!(review.verdict.as_str(), "approved" | "changes_requested")
        || review.comments.len() > comment_limit.min(MAX_AI_REVIEW_COMMENTS)
    {
        return Err("invalid_output");
    }
    let fixes: HashMap<&str, &str> = review
        .suggested_fixes
        .iter()
        .map(|fix| (fix.comment_id.as_str(), fix.note.as_str()))
        .collect();
    let mut seen = std::collections::HashSet::new();
    let mut comments = Vec::with_capacity(review.comments.len());
    for comment in review.comments {
        if comment.section.len() > 512
            || comment.selection.len() > 2048
            || comment.body.trim().is_empty()
            || comment.body.len() > 4096
            || !matches!(comment.severity.as_str(), "low" | "med" | "high")
        {
            return Err("invalid_output");
        }
        let id = match comment.id {
            Some(id) if valid_bounded_id(&id) => id,
            Some(_) => return Err("invalid_output"),
            None => format!(
                "comment_{}",
                &digest_hex(
                    format!(
                        "{}\0{}\0{}",
                        comment.section, comment.selection, comment.body
                    )
                    .as_bytes()
                )[..32]
            ),
        };
        if !seen.insert(id.clone()) {
            return Err("duplicate_comment");
        }
        let suggested_fix = fixes.get(id.as_str()).copied().unwrap_or_default();
        if suggested_fix.len() > 4096 {
            return Err("invalid_output");
        }
        comments.push(AIReviewCommentPayload {
            id,
            section: comment.section,
            selection: comment.selection,
            severity: comment.severity,
            body: comment.body,
            suggested_fix: suggested_fix.to_string(),
        });
    }
    if review
        .suggested_fixes
        .iter()
        .any(|fix| !seen.contains(&fix.comment_id))
    {
        return Err("orphaned_fix");
    }
    Ok((review.verdict, comments))
}
