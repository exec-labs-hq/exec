//! The review report format: one Markdown file per review run.
//!
//! A review agent writes `.exec/reviews/<id>.md`. The file is committed with
//! the work, so every clone sees the same findings. The format is strict, like
//! plan files, so the board never guesses: a report that does not parse is
//! shown with the reason and the line to fix, never silently read as empty.
//!
//! ```text
//! ---
//! exec: review/v1
//! id: 20261003-143015-ab12
//! plan: EXE-12-login-token
//! reviewer: Claude Code / Opus 4 / High
//! reviewed: 2026-10-03T14:30:15Z
//! summary: Two issues in the session code, one fixed since the last review.
//! ---
//!
//! ## Findings
//!
//! <!-- exec-review:v1 agent-managed -->
//! - [ ] R1 high Session token never expires
//!   - Location: src/auth/session.ts:42
//! - [x] R2 low Unused import in the login form
//! ```

pub(crate) mod example;
mod parse;
pub mod scan;
pub mod view;

#[cfg(test)]
mod parse_tests;
#[cfg(test)]
mod scan_tests;

pub use parse::{parse_report, parse_report_name};

/// Schema line value (`exec: review/v1`).
pub const REVIEW_SCHEMA: &str = "review/v1";
/// The marker that opens the findings list.
pub const FINDINGS_MARKER: &str = "<!-- exec-review:v1 agent-managed -->";
pub const FINDINGS_HEADING: &str = "## Findings";
/// The `plan` value of a review that is not about a plan.
pub const NO_PLAN: &str = "none";

pub const MAX_FINDINGS: usize = 50;
pub const MAX_FINDING_TITLE_CHARS: usize = 120;
pub const MAX_REVIEWER_CHARS: usize = 80;
pub const MAX_REVIEW_SUMMARY_CHARS: usize = 200;
pub const MAX_LOCATION_CHARS: usize = 300;

/// How bad a finding is. The words are the file format.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Severity {
    High,
    Medium,
    Low,
}

impl Severity {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "high" => Some(Self::High),
            "medium" => Some(Self::Medium),
            "low" => Some(Self::Low),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::High => "high",
            Self::Medium => "medium",
            Self::Low => "low",
        }
    }
}

/// Where a finding points: a repository-relative file and, optionally, a line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Location {
    pub path: String,
    pub line: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finding {
    /// The number in `R<number>`, 1 to 99.
    pub number: u8,
    pub severity: Severity,
    pub title: String,
    /// `[x]`: the worktree holds evidence that this finding is addressed.
    pub resolved: bool,
    pub location: Option<Location>,
}

impl Finding {
    /// `R1`, `R12`, as written in the file.
    pub fn id(&self) -> String {
        format!("R{}", self.number)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReviewReport {
    pub id: String,
    /// The plan folder this review is about, or `None` for `plan: none`.
    pub plan: Option<String>,
    pub reviewer: String,
    pub reviewed: String,
    pub summary: String,
    pub findings: Vec<Finding>,
}

impl ReviewReport {
    pub fn open_count(&self) -> usize {
        self.findings
            .iter()
            .filter(|finding| !finding.resolved)
            .count()
    }
}

/// Every way a review report can be invalid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewErrorCode {
    HeaderDelimiter,
    FieldOrder,
    BadSchema,
    BadId,
    IdMismatch,
    BadPlan,
    BadReviewer,
    BadReviewed,
    BadSummary,
    MissingBlankLine,
    FindingsMissing,
    FindingsDuplicate,
    FindingsMarker,
    FindingItem,
    FindingIds,
    FindingCount,
    FindingDetail,
    BadLocation,
    FileUnreadable,
}

impl ReviewErrorCode {
    /// Fixed, content-free explanation. Never contains file text or a path.
    pub const fn message(self) -> &'static str {
        match self {
            Self::HeaderDelimiter => "The header must be lines 1 to 8, between two --- lines",
            Self::FieldOrder => "A header field is missing, extra, or out of order",
            Self::BadSchema => "The exec line is not review/v1",
            Self::BadId => "The id must look like 20261003-143015-ab12",
            Self::IdMismatch => "The id does not match the file name",
            Self::BadPlan => "The plan must be a plan folder name or none",
            Self::BadReviewer => "The reviewer must be 1 to 80 characters",
            Self::BadReviewed => "The reviewed time must look like 2026-10-02T14:02:00Z",
            Self::BadSummary => "The summary must be 1 to 200 characters",
            Self::MissingBlankLine => "Line 9 must be blank",
            Self::FindingsMissing => "A Findings section is required",
            Self::FindingsDuplicate => "There must be exactly one Findings section",
            Self::FindingsMarker => "The findings must start with the agent-managed marker",
            Self::FindingItem => "A findings line is not a valid finding",
            Self::FindingIds => "Finding ids must be unique and ascending",
            Self::FindingCount => "A review has at most 50 findings",
            Self::FindingDetail => "A detail line must follow a finding and is not a checkbox",
            Self::BadLocation => "A location must be a relative file path, with an optional :line",
            Self::FileUnreadable => "The file could not be read",
        }
    }
}

/// A validation failure with the 1-based line it was found on, when known.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReviewError {
    pub code: ReviewErrorCode,
    pub line: Option<usize>,
}

impl ReviewError {
    pub(crate) const fn new(code: ReviewErrorCode) -> Self {
        Self { code, line: None }
    }

    pub(crate) const fn at(code: ReviewErrorCode, line: usize) -> Self {
        Self {
            code,
            line: Some(line),
        }
    }

    /// Short reason, for example `The id does not match the file name (line 3)`.
    pub fn reason(&self) -> String {
        match self.line {
            Some(line) => format!("{} (line {line})", self.code.message()),
            None => self.code.message().to_string(),
        }
    }
}

impl std::fmt::Display for ReviewError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.reason())
    }
}

impl std::error::Error for ReviewError {}
