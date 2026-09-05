//! Validating what a workspace reviewer returned.
//!
//! Everything here treats the input as hostile. A reviewer reads repository
//! content, repository content can contain instructions aimed at it, and the
//! result lands in a person's interface. The residual prompt-injection risk is
//! accepted because review output is advisory, strictly structured, bounded, and
//! never applied automatically - and this module is where "strictly structured
//! and bounded" is actually enforced.
//!
//! Nothing invalid is ever stored. A run whose output fails any check here
//! settles as failed with a reason code from the closed vocabulary, so no
//! fragment of unvalidated harness output can reach the interface.

use std::collections::HashSet;

use serde::Deserialize;

use crate::store::reviews::WorkspaceReviewCommentInput;

/// The result document is bounded before it is parsed. A reviewer that returns
/// more than this has misunderstood the request, and reading it would put an
/// unbounded allocation in front of a JSON parser.
pub(crate) const MAX_RESULT_BYTES: u64 = 256 * 1024;

/// Per-field ceilings. They are generous enough for a real finding and small
/// enough that three reviewers cannot fill a person's database.
const MAX_PATH_BYTES: usize = 1_024;
/// Counted in Unicode scalar values, not bytes: a limit that let one alphabet
/// write four times as much as another would be its own kind of bug.
const MAX_TITLE_SCALARS: usize = 160;
const MAX_BODY_BYTES: usize = 4_096;

/// The file name a reviewer writes its result to, inside its own run directory.
pub(crate) const RESULT_FILE: &str = "review-result.json";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawResult {
    schema_version: u8,
    tree_oid: String,
    harness_id: String,
    model_id: String,
    comments: Vec<RawComment>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawComment {
    id: String,
    /// Absent or null means a repository-level observation with no anchor.
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    start_line: Option<i64>,
    #[serde(default)]
    end_line: Option<i64>,
    severity: String,
    title: String,
    body: String,
}

/// Exactly what a run was given, and how much it was allowed to say.
pub(crate) struct WorkspaceExpectation<'a> {
    pub tree_oid: &'a str,
    pub harness_id: &'a str,
    pub model_id: &'a str,
    pub comment_limit: usize,
    /// Paths the reviewed range actually changed.
    ///
    /// A line-anchored comment about an unchanged file cannot be opened in the
    /// diff and is usually a reviewer describing something it was told about
    /// rather than something it read.
    pub changed_paths: &'a HashSet<String>,
}

/// Why a result was refused. Diagnostic detail only: the coordinator maps these
/// onto the public reason vocabulary, so none of these strings reaches a person.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OutputRefusal {
    Unreadable,
    IdentityMismatch,
    TooManyComments,
    MalformedComment,
}

/// Validate one reviewer's result against the exact input it was handed.
pub(crate) fn validate_workspace_result(
    bytes: &[u8],
    expected: &WorkspaceExpectation<'_>,
) -> Result<Vec<WorkspaceReviewCommentInput>, OutputRefusal> {
    let raw: RawResult = serde_json::from_slice(bytes).map_err(|_| OutputRefusal::Unreadable)?;
    if raw.schema_version != 1 {
        return Err(OutputRefusal::Unreadable);
    }
    // Identity is bound at admission. A result claiming another tree, harness,
    // or model is describing something this run was never given.
    if raw.tree_oid != expected.tree_oid
        || raw.harness_id != expected.harness_id
        || raw.model_id != expected.model_id
    {
        return Err(OutputRefusal::IdentityMismatch);
    }
    if raw.comments.len() > expected.comment_limit {
        return Err(OutputRefusal::TooManyComments);
    }

    let mut seen = HashSet::with_capacity(raw.comments.len());
    let mut comments = Vec::with_capacity(raw.comments.len());
    for comment in raw.comments {
        if !valid_identifier(&comment.id) || !seen.insert(comment.id.clone()) {
            return Err(OutputRefusal::MalformedComment);
        }
        if !matches!(comment.severity.as_str(), "low" | "med" | "high") {
            return Err(OutputRefusal::MalformedComment);
        }
        let title = comment.title.trim();
        let body = comment.body.trim();
        if title.is_empty()
            || title.chars().count() > MAX_TITLE_SCALARS
            || body.is_empty()
            || body.len() > MAX_BODY_BYTES
        {
            return Err(OutputRefusal::MalformedComment);
        }
        let path = match comment.path.as_deref().map(str::trim) {
            None | Some("") => {
                // A repository-level observation has no file, so it cannot have
                // a line range either.
                if comment.start_line.is_some() || comment.end_line.is_some() {
                    return Err(OutputRefusal::MalformedComment);
                }
                None
            }
            Some(path) => {
                if path.len() > MAX_PATH_BYTES || !expected.changed_paths.contains(path) {
                    return Err(OutputRefusal::MalformedComment);
                }
                Some(path.to_string())
            }
        };
        // A range is present or absent as a whole, and must be a real forward
        // span. A reversed or zero range cannot be shown in a diff.
        let range = match (comment.start_line, comment.end_line) {
            (None, None) => None,
            (Some(start), Some(end)) if start >= 1 && end >= start => Some((start, end)),
            _ => return Err(OutputRefusal::MalformedComment),
        };
        comments.push(WorkspaceReviewCommentInput {
            id: comment.id,
            path,
            start_line: range.map(|(start, _)| start),
            end_line: range.map(|(_, end)| end),
            severity: comment.severity,
            title: title.to_string(),
            body: body.to_string(),
        });
    }
    Ok(comments)
}

fn valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn changed() -> HashSet<String> {
        ["src/auth/session.ts".to_string()].into_iter().collect()
    }

    fn expectation<'a>(changed: &'a HashSet<String>) -> WorkspaceExpectation<'a> {
        WorkspaceExpectation {
            tree_oid: "7ac90f1",
            harness_id: "codex",
            model_id: "gpt-5",
            comment_limit: 2,
            changed_paths: changed,
        }
    }

    fn document(comments: &str) -> String {
        format!(
            r#"{{"schemaVersion":1,"treeOid":"7ac90f1","harnessId":"codex","modelId":"gpt-5","comments":[{comments}]}}"#
        )
    }

    const ANCHORED: &str = r#"{"id":"c1","path":"src/auth/session.ts","startLine":42,"endLine":46,"severity":"high","title":"Refresh token can be reused after logout","body":"Invalidate the token."}"#;
    const GENERAL: &str = r#"{"id":"c2","severity":"low","title":"Consider a shared fixture","body":"Several tests repeat setup."}"#;

    #[test]
    fn a_well_formed_result_yields_bounded_comments() {
        let changed = changed();
        let comments = validate_workspace_result(
            document(&format!("{ANCHORED},{GENERAL}")).as_bytes(),
            &expectation(&changed),
        )
        .expect("valid");

        assert_eq!(comments.len(), 2);
        assert_eq!(comments[0].path.as_deref(), Some("src/auth/session.ts"));
        assert_eq!(comments[0].start_line, Some(42));
        assert_eq!(comments[0].end_line, Some(46));
        // A repository-level observation is allowed, but only with no anchor at
        // all - never a file without a range or a range without a file.
        assert_eq!(comments[1].path, None);
        assert_eq!(comments[1].start_line, None);
    }

    #[test]
    fn a_result_must_describe_the_input_this_run_was_actually_given() {
        let changed = changed();
        // Identity is bound at admission. Each of these is a result that would
        // settle *this* run with another run's - or another tree's - findings.
        for (name, tree, harness, model) in [
            ("another tree", "deadbee", "codex", "gpt-5"),
            ("another harness", "7ac90f1", "claude", "gpt-5"),
            ("another model", "7ac90f1", "codex", "opus"),
        ] {
            let tampered = format!(
                r#"{{"schemaVersion":1,"treeOid":"{tree}","harnessId":"{harness}","modelId":"{model}","comments":[{ANCHORED}]}}"#
            );
            assert_eq!(
                validate_workspace_result(tampered.as_bytes(), &expectation(&changed)),
                Err(OutputRefusal::IdentityMismatch),
                "{name} must not settle this run"
            );
        }

        // The unmodified document is accepted, which is what makes the three
        // refusals above meaningful rather than incidental.
        assert!(
            validate_workspace_result(document(ANCHORED).as_bytes(), &expectation(&changed))
                .is_ok()
        );
    }

    #[test]
    fn a_reviewer_cannot_exceed_the_allotment_its_peers_were_promised() {
        let changed = changed();
        let mut expectation = expectation(&changed);
        expectation.comment_limit = 1;
        assert_eq!(
            validate_workspace_result(
                document(&format!("{ANCHORED},{GENERAL}")).as_bytes(),
                &expectation
            ),
            Err(OutputRefusal::TooManyComments)
        );
    }

    #[test]
    fn malformed_comments_are_refused_rather_than_partially_stored() {
        let changed = changed();
        let expected = expectation(&changed);
        let cases = [
            // An anchor on a file the reviewed range never changed cannot be
            // opened in the diff, and usually means the reviewer is describing
            // something it was told about rather than something it read.
            r#"{"id":"c1","path":"src/untouched.ts","severity":"low","title":"t","body":"b"}"#,
            // A range with no file, and a file range that runs backwards.
            r#"{"id":"c1","startLine":1,"endLine":2,"severity":"low","title":"t","body":"b"}"#,
            r#"{"id":"c1","path":"src/auth/session.ts","startLine":9,"endLine":4,"severity":"low","title":"t","body":"b"}"#,
            r#"{"id":"c1","path":"src/auth/session.ts","startLine":0,"endLine":4,"severity":"low","title":"t","body":"b"}"#,
            // Half a range is not a range.
            r#"{"id":"c1","path":"src/auth/session.ts","startLine":4,"severity":"low","title":"t","body":"b"}"#,
            // Severity outside the closed set, and empty text.
            r#"{"id":"c1","severity":"critical","title":"t","body":"b"}"#,
            r#"{"id":"c1","severity":"low","title":"   ","body":"b"}"#,
            r#"{"id":"c1","severity":"low","title":"t","body":""}"#,
            // An identifier that is not one.
            r#"{"id":"../../etc/passwd","severity":"low","title":"t","body":"b"}"#,
        ];
        for case in cases {
            assert_eq!(
                validate_workspace_result(document(case).as_bytes(), &expected),
                Err(OutputRefusal::MalformedComment),
                "{case}"
            );
        }

        // Two comments sharing an id would let one overwrite the other.
        assert_eq!(
            validate_workspace_result(
                document(&format!("{ANCHORED},{ANCHORED}")).as_bytes(),
                &expected
            ),
            Err(OutputRefusal::MalformedComment)
        );
    }

    #[test]
    fn oversized_text_is_measured_the_way_a_reader_experiences_it() {
        let changed = changed();
        let expected = expectation(&changed);

        // Titles are bounded in scalar values, so a non-Latin script is not
        // silently allowed a quarter of the room.
        let long_title = "\u{3042}".repeat(MAX_TITLE_SCALARS + 1);
        let case = format!(r#"{{"id":"c1","severity":"low","title":"{long_title}","body":"b"}}"#);
        assert_eq!(
            validate_workspace_result(document(&case).as_bytes(), &expected),
            Err(OutputRefusal::MalformedComment)
        );
        let exact_title = "\u{3042}".repeat(MAX_TITLE_SCALARS);
        let case = format!(r#"{{"id":"c1","severity":"low","title":"{exact_title}","body":"b"}}"#);
        assert!(validate_workspace_result(document(&case).as_bytes(), &expected).is_ok());

        let long_body = "x".repeat(MAX_BODY_BYTES + 1);
        let case = format!(r#"{{"id":"c1","severity":"low","title":"t","body":"{long_body}"}}"#);
        assert_eq!(
            validate_workspace_result(document(&case).as_bytes(), &expected),
            Err(OutputRefusal::MalformedComment)
        );
    }

    #[test]
    fn anything_that_is_not_the_agreed_document_is_unreadable() {
        let changed = changed();
        let expected = expectation(&changed);
        for case in [
            "",
            "not json",
            "[]",
            r#"{"schemaVersion":2,"treeOid":"7ac90f1","harnessId":"codex","modelId":"gpt-5","comments":[]}"#,
            // Unknown fields are refused rather than ignored: a reviewer adding
            // its own keys has not followed the contract, and silently dropping
            // them hides that.
            r#"{"schemaVersion":1,"treeOid":"7ac90f1","harnessId":"codex","modelId":"gpt-5","comments":[],"verdict":"approved"}"#,
        ] {
            assert_eq!(
                validate_workspace_result(case.as_bytes(), &expected),
                Err(OutputRefusal::Unreadable),
                "{case}"
            );
        }
    }
}
