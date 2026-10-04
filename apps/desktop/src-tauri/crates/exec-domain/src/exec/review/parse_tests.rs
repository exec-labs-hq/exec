//! The review report grammar.

use super::example::EXAMPLE_REPORT;
use super::{parse_report, parse_report_name, Location, ReviewErrorCode, Severity};

const ID: &str = "20261003-143015-ab12";

pub(super) const VALID: &str = "---
exec: review/v1
id: 20261003-143015-ab12
plan: EXE-12-login-token
reviewer: Claude Code / Opus 4 / High
reviewed: 2026-10-03T14:30:15Z
summary: Two issues in the session code, one fixed since the last review.
---

## Summary

Prose the parser ignores.

## Findings

<!-- exec-review:v1 agent-managed -->
- [ ] R1 high Session token never expires
  - Location: src/auth/session.ts:42-50
  - Evidence: createToken sets no expiry.
  - Action: Add a 24 hour expiry.
- [x] R2 low Unused import in the login form
  - Location: src/login.tsx
  - Resolution: Removed.
  - Previously: 20261002-090000-cd34 R4

## Notes

Also ignored.
";

fn error_code(text: &str) -> (ReviewErrorCode, Option<usize>) {
    let error = parse_report(ID, text).unwrap_err();
    (error.code, error.line)
}

#[test]
fn a_valid_report_parses_header_findings_and_locations() {
    let report = parse_report(ID, VALID).unwrap();

    assert_eq!(report.id, ID);
    assert_eq!(report.plan.as_deref(), Some("EXE-12-login-token"));
    assert_eq!(report.reviewer, "Claude Code / Opus 4 / High");
    assert_eq!(report.reviewed, "2026-10-03T14:30:15Z");
    assert_eq!(report.findings.len(), 2);
    assert_eq!(report.open_count(), 1);
    let first = &report.findings[0];
    assert_eq!(
        (first.id(), first.severity, first.resolved),
        ("R1".to_string(), Severity::High, false)
    );
    assert_eq!(
        first.location,
        Some(Location {
            path: "src/auth/session.ts".into(),
            line: Some(42)
        })
    );
    let second = &report.findings[1];
    assert!(second.resolved);
    assert_eq!(second.location.as_ref().unwrap().line, None);
}

#[test]
fn plan_none_and_an_empty_list_are_a_clean_review() {
    let text = VALID
        .replace("plan: EXE-12-login-token", "plan: none")
        .split("<!-- exec-review:v1 agent-managed -->")
        .next()
        .unwrap()
        .to_string()
        + "<!-- exec-review:v1 agent-managed -->\nNone.\n";

    let report = parse_report(ID, &text).unwrap();

    assert_eq!(report.plan, None);
    assert!(report.findings.is_empty());
}

#[test]
fn crlf_line_endings_parse_the_same() {
    let report = parse_report(ID, &VALID.replace('\n', "\r\n")).unwrap();
    assert_eq!(report.findings.len(), 2);
}

#[test]
fn file_names_must_be_a_sortable_report_id() {
    assert_eq!(parse_report_name("20261003-143015-ab12.md"), Some(ID));
    for name in [
        "20261003-143015-ab12.txt",
        "2026103-143015-ab12.md",
        "20261003-14301-ab12.md",
        "20261003-143015-ab1.md",
        "20261003-143015-AB12.md",
        "20261003-143015-ab12-x.md",
        "20261003-143015-abcdefghijklm.md",
        "../20261003-143015-ab12.md",
    ] {
        assert_eq!(parse_report_name(name), None, "{name}");
    }
}

#[test]
fn every_header_rule_reports_its_line() {
    let cases = [
        (
            "exec: review/v1",
            "exec: review/v2",
            ReviewErrorCode::BadSchema,
            2,
        ),
        (
            "id: 20261003-143015-ab12",
            "id: nope",
            ReviewErrorCode::BadId,
            3,
        ),
        (
            "id: 20261003-143015-ab12",
            "id: 20261003-143015-zz99",
            ReviewErrorCode::IdMismatch,
            3,
        ),
        (
            "plan: EXE-12-login-token",
            "plan: login",
            ReviewErrorCode::BadPlan,
            4,
        ),
        (
            "reviewer: Claude Code / Opus 4 / High",
            "reviewer:",
            ReviewErrorCode::BadReviewer,
            5,
        ),
        (
            "reviewed: 2026-10-03T14:30:15Z",
            "reviewed: today",
            ReviewErrorCode::BadReviewed,
            6,
        ),
        (
            "summary: Two issues in the session code, one fixed since the last review.",
            "summary:",
            ReviewErrorCode::BadSummary,
            7,
        ),
        (
            "plan: EXE-12-login-token\nreviewer: Claude Code / Opus 4 / High",
            "reviewer: Claude Code / Opus 4 / High\nplan: EXE-12-login-token",
            ReviewErrorCode::FieldOrder,
            4,
        ),
    ];
    for (from, to, code, line) in cases {
        let text = VALID.replacen(from, to, 1);
        assert_eq!(error_code(&text), (code, Some(line)), "{from} -> {to}");
    }
    assert_eq!(
        error_code(&VALID.replacen("---\n", "", 1)).0,
        ReviewErrorCode::HeaderDelimiter
    );
    assert_eq!(
        error_code(&VALID.replacen("---\n\n## Summary", "---\nx\n## Summary", 1)),
        (ReviewErrorCode::MissingBlankLine, Some(9))
    );
}

#[test]
fn every_findings_rule_reports_its_line() {
    let findings_at = |replacement: &str| {
        let head = VALID.split("<!-- exec-review").next().unwrap();
        format!("{head}<!-- exec-review:v1 agent-managed -->\n{replacement}")
    };
    // The marker is line 16, so the first finding is line 17.
    let cases = [
        (
            "- [ ] R1 urgent Bad severity\n",
            ReviewErrorCode::FindingItem,
        ),
        ("- [ ] R0 high Zero id\n", ReviewErrorCode::FindingItem),
        ("- [ ] R1 high \n", ReviewErrorCode::FindingItem),
        ("- [X] R1 high Capital x\n", ReviewErrorCode::FindingItem),
        ("  - Location: a.ts\n", ReviewErrorCode::FindingDetail),
        (
            "- [ ] R1 high A\n  - [ ] R2 low Indented\n",
            ReviewErrorCode::FindingDetail,
        ),
        (
            "None.\n- [ ] R1 high After none\n",
            ReviewErrorCode::FindingItem,
        ),
        (
            "- [ ] R2 high B\n- [ ] R1 high A\n",
            ReviewErrorCode::FindingIds,
        ),
        (
            "- [ ] R1 high A\n  - Location: /etc/passwd\n",
            ReviewErrorCode::BadLocation,
        ),
        (
            "- [ ] R1 high A\n  - Location: src/../x.ts\n",
            ReviewErrorCode::BadLocation,
        ),
        (
            "- [ ] R1 high A\n  - Location: a.ts:0\n",
            ReviewErrorCode::BadLocation,
        ),
        (
            "- [ ] R1 high A\n  - Location: a.ts:9-3\n",
            ReviewErrorCode::BadLocation,
        ),
        (
            "- [ ] R1 high A\n  - Location: a.ts\n  - Location: b.ts\n",
            ReviewErrorCode::BadLocation,
        ),
    ];
    for (body, code) in cases {
        assert_eq!(error_code(&findings_at(body)).0, code, "{body}");
    }
    let too_many: String = (1..=51).map(|n| format!("- [ ] R{n} low F{n}\n")).collect();
    assert_eq!(
        error_code(&findings_at(&too_many)),
        (ReviewErrorCode::FindingCount, Some(17 + 50))
    );
}

#[test]
fn the_findings_section_is_required_once_with_its_marker() {
    assert_eq!(
        error_code(&VALID.replace("## Findings", "## Results")).0,
        ReviewErrorCode::FindingsMissing
    );
    assert_eq!(
        error_code(&format!("{VALID}\n## Findings\n")).0,
        ReviewErrorCode::FindingsDuplicate
    );
    assert_eq!(
        error_code(&VALID.replace("<!-- exec-review:v1 agent-managed -->\n", "")),
        (ReviewErrorCode::FindingsMarker, Some(16))
    );
}

#[test]
fn the_example_the_review_skill_ships_is_a_valid_report() {
    let report = parse_report("20261003-143015-k3x9", EXAMPLE_REPORT).unwrap();

    assert_eq!(report.findings.len(), 3);
    assert_eq!(report.open_count(), 2);
    assert_eq!(report.plan.as_deref(), Some("EXE-12-login-token"));
}
