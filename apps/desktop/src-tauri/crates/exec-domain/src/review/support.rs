//! Shared review validation, identifiers, and prompt construction.

use std::collections::HashSet;

use sha2::{Digest, Sha256};

use crate::reliability::ServiceError;

use super::{ReviewerSelection, MAX_REVIEWERS};

pub fn invalid_request() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "That review could not be started.",
        false,
    )
}

pub fn auth_error() -> ServiceError {
    ServiceError::new("unauthenticated", "Sign in to continue.", true)
}

/// One to three distinct reviewers, each with its own run identity.
///
/// Two identical reviewers are two provider charges for one opinion, and a
/// reused run id would let one reviewer settle another's result.
pub fn validate_reviewers(reviewers: &[ReviewerSelection]) -> Result<(), ServiceError> {
    if reviewers.is_empty() || reviewers.len() > MAX_REVIEWERS {
        return Err(invalid_request());
    }
    let mut seen_pairs = HashSet::new();
    let mut seen_runs = HashSet::new();
    for reviewer in reviewers {
        if !bounded_id(&reviewer.run_id)
            || reviewer.harness_id.trim().is_empty()
            || reviewer.harness_id.len() > 128
            || reviewer.model_id.trim().is_empty()
            || reviewer.model_id.len() > 256
            || !seen_pairs.insert((reviewer.harness_id.clone(), reviewer.model_id.clone()))
            || !seen_runs.insert(reviewer.run_id.clone())
        {
            return Err(invalid_request());
        }
    }
    Ok(())
}

pub fn bounded_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Validate the opaque comment identity returned by the workspace review store.
///
/// A stored comment is scoped by the reviewer run (`run_id:comment_id`) so two
/// reviewers may both use an otherwise valid identifier such as `c1`.
pub fn bounded_workspace_comment_id(value: &str) -> bool {
    let Some((run_id, comment_id)) = value.split_once(':') else {
        return false;
    };
    bounded_id(run_id) && bounded_id(comment_id) && !comment_id.contains(':')
}

/// Bind an admission to its exact content.
///
/// Reusing one operation id for a different submission must be refused rather
/// than silently replayed, so the hash covers everything that decides what will
/// run, including reviewer order.
pub fn request_hash(batch_id: &str, revision: &str, reviewers: &[ReviewerSelection]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(batch_id.as_bytes());
    hasher.update([0]);
    hasher.update(revision.as_bytes());
    for reviewer in reviewers {
        hasher.update([0]);
        hasher.update(reviewer.run_id.as_bytes());
        hasher.update([0]);
        hasher.update(reviewer.harness_id.as_bytes());
        hasher.update([0]);
        hasher.update(reviewer.model_id.as_bytes());
    }
    format!("{:x}", hasher.finalize())
}

/// The prompt one plan reviewer receives.
///
/// It states the reviewer's own allotment rather than the batch ceiling, so
/// three reviewers cannot each believe they may return 200 comments. The
/// instructions are guidance, not a sandbox: the enforced guarantees are the
/// validator, the comment allotment, and the fact that nothing here is applied
/// without a person saying so.
pub fn plan_review_prompt(
    slug: &str,
    revision: &str,
    digest: &str,
    relative_path: &str,
    harness_id: &str,
    model_id: &str,
    comment_limit: usize,
) -> String {
    [
        "Review the active confirmed Exec plan as a senior software architect.".to_string(),
        "Focus on correctness, system design, scalability, reliability, security, maintainability, and testability.".to_string(),
        "This is comments-only. Do not edit plan.md, any revision file, source code, or task progress.".to_string(),
        format!("Read the immutable revision {revision} under .exec/goals/{slug}/revisions/."),
        format!("Write exactly one JSON document to {relative_path}."),
        "Write to a sibling temporary file first, fsync if supported, then rename it into place.".to_string(),
        format!(
            "The JSON must be: {{\"schemaVersion\":1,\"planRevisionId\":\"{revision}\",\"planDigest\":\"{digest}\",\"harnessId\":\"{harness_id}\",\"modelId\":\"{model_id}\",\"verdict\":\"approved|changes_requested\",\"comments\":[{{\"id\":\"stable-id\",\"section\":\"heading\",\"selection\":\"exact text\",\"severity\":\"low|med|high\",\"body\":\"actionable comment\"}}],\"suggestedFixes\":[{{\"commentId\":\"stable-id\",\"note\":\"brief direction\"}}]}}."
        ),
        format!("Return no more than {comment_limit} comments. Keep each body under 4096 bytes and each selection under 2048 bytes."),
        // A wall of prose cannot be triaged in a 300px rail. The shape asked
        // for here is what the surface renders as separate blocks.
        BODY_FORMAT_RULE.to_string(),
    ]
    .join("\n")
}

/// How every reviewer is asked to shape one comment body.
///
/// Three short parts, in a fixed order, separated by blank lines. The surface
/// splits on those blank lines and labels, so a body that follows this reads as
/// a finding with an impact and a fix rather than one long paragraph. Nothing
/// downstream depends on compliance: an unstructured body still renders, just
/// as a single block.
pub const BODY_FORMAT_RULE: &str = concat!(
    "Write each body as up to three short parts separated by blank lines, in this order: ",
    "one sentence stating the problem; then a line starting with 'Impact: ' saying what breaks or degrades; ",
    "then a line starting with 'Fix: ' giving the concrete change to make. ",
    "Use '- ' bullets only inside the Fix part, at most three. ",
    "No Markdown, headings, code fences, or links. Plain sentences only."
);

/// The compact, evidence-led form for workspace code review only.
///
/// It stays in the existing validated body string so historical projections and
/// the review result schema do not need to change. The renderer recognizes
/// only the two labelled fences below; every other body remains plain text.
pub const WORKSPACE_BODY_FORMAT_RULE: &str = concat!(
    "Write one short explanation of one or two sentences that names the concrete failure and its trigger. ",
    "Then add only useful sections in this order: 'Impact: ' with one consequence; 'Evidence:' followed by one language-tagged code fence; ",
    "'Suggestion:' followed by one language-tagged code fence containing the exact replacement or addition; and 'Verify: ' with one focused check. ",
    "Evidence and Suggestion are optional, but include them when code materially improves the decision. ",
    "Use at most one Evidence and one Suggestion block, each 3 to 8 lines. Quote only the smallest relevant source excerpt and never repeat a whole function. ",
    "Keep the body to six compact blocks or fewer. Use no Markdown, headings, links, or code fences except those labelled Evidence and Suggestion."
);
