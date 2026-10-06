//! The plan folder format: strict headers and checklists in Markdown.
//!
//! The `status` line in a `plan.md` header is the only source of plan state.
//! This grammar has two implementations, this module for the board and the
//! Python planning driver for the agent. The shared fixtures in `fixtures/`
//! must give identical results in both. Validation is done by hand on purpose:
//! the crate has no regex dependency, and every rule is a plain string check.

pub mod board;
mod checklist;
mod document;
mod header;
pub(crate) mod provision;
pub mod scan;
pub(crate) mod templates;

#[cfg(test)]
mod provision_tests;
#[cfg(test)]
mod scan_merge_tests;
#[cfg(test)]
mod scan_tests;
#[cfg(test)]
mod tests;

pub use checklist::{parse_checklist, Checklist, ChecklistItem};
pub use document::{derive_lane, parse_file_name, parse_folder_name, FileKind, Meta, PlanDocument};
pub(crate) use header::{field_value, valid_updated, within};
pub use header::{
    parse_doc_header, parse_plan_header, DocHeader, DocKind, PlanHeader, PlanKind, PlanStatus,
};

/// Schema line values (`exec: <schema>`).
pub const PLAN_SCHEMA: &str = "plan/v1";
pub const DOC_SCHEMA: &str = "doc/v1";

/// The marker that opens every checklist body.
pub const CHECKLIST_MARKER: &str = "<!-- exec-checklist:v1 agent-managed -->";
pub const CHECKLIST_HEADING: &str = "## Checklist";

/// Approval note written on line 11 of `plan.md` by the driver.
pub const NOTE_PENDING: &str = "> Human approval required. Not approved yet.";
pub const NOTE_APPROVED: &str = "> Approved by human.";

pub const MAX_TITLE_CHARS: usize = 80;
pub const MAX_SUMMARY_CHARS: usize = 140;
pub const MAX_CHECKLIST_ITEMS: usize = 30;
pub const MAX_ITEM_TEXT_CHARS: usize = 100;
pub const MAX_SLUG_CHARS: usize = 40;

/// Scanner bounds.
pub const MAX_CHECKOUTS: usize = 64;
pub const MAX_FOLDERS: usize = 500;
pub const MAX_FILES_PER_FOLDER: usize = 16;

/// Every way a plan file can be invalid. The code strings are shared with the
/// Python driver and the fixtures, so renaming one is a contract change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlanErrorCode {
    FolderName,
    FileName,
    HeaderDelimiter,
    FieldOrder,
    BadSchema,
    BadId,
    IdMismatch,
    BadKind,
    KindMismatch,
    BadStatus,
    BadTitle,
    BadSummary,
    BadUpdated,
    MissingBlankLine,
    BadNote,
    ChecklistMissing,
    ChecklistDuplicate,
    ChecklistMarker,
    ChecklistItem,
    ChecklistIds,
    ChecklistCount,
    ChecklistForbidden,
    /// Scanner only: the folder has no `plan.md`.
    PlanMissing,
    /// Scanner only: the file is unreadable, too large, or not UTF-8 text.
    FileUnreadable,
}

impl PlanErrorCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::FolderName => "folder_name",
            Self::FileName => "file_name",
            Self::HeaderDelimiter => "header_delimiter",
            Self::FieldOrder => "field_order",
            Self::BadSchema => "bad_schema",
            Self::BadId => "bad_id",
            Self::IdMismatch => "id_mismatch",
            Self::BadKind => "bad_kind",
            Self::KindMismatch => "kind_mismatch",
            Self::BadStatus => "bad_status",
            Self::BadTitle => "bad_title",
            Self::BadSummary => "bad_summary",
            Self::BadUpdated => "bad_updated",
            Self::MissingBlankLine => "missing_blank_line",
            Self::BadNote => "bad_note",
            Self::ChecklistMissing => "checklist_missing",
            Self::ChecklistDuplicate => "checklist_duplicate",
            Self::ChecklistMarker => "checklist_marker",
            Self::ChecklistItem => "checklist_item",
            Self::ChecklistIds => "checklist_ids",
            Self::ChecklistCount => "checklist_count",
            Self::ChecklistForbidden => "checklist_forbidden",
            Self::PlanMissing => "plan_missing",
            Self::FileUnreadable => "file_unreadable",
        }
    }

    /// Fixed, content-free explanation. Never contains file text or a path.
    pub const fn message(self) -> &'static str {
        match self {
            Self::FolderName => "The plan folder name is not valid",
            Self::FileName => "The file name is not allowed in a plan folder",
            Self::HeaderDelimiter => "The header must be lines 1 to 9, between two --- lines",
            Self::FieldOrder => "A header field is missing, extra, or out of order",
            Self::BadSchema => "The exec line is not the expected schema",
            Self::BadId => "The id is not valid",
            Self::IdMismatch => "The id does not match the folder name",
            Self::BadKind => "The kind is not allowed",
            Self::KindMismatch => "The kind does not match the file name",
            Self::BadStatus => "The status is not allowed",
            Self::BadTitle => "The title must be 1 to 80 characters",
            Self::BadSummary => "The summary must be 1 to 140 characters",
            Self::BadUpdated => "The updated time must look like 2026-10-02T14:02:00Z",
            Self::MissingBlankLine => "Line 10 must be blank",
            Self::BadNote => "Line 11 must start with > ",
            Self::ChecklistMissing => "A checklist is required",
            Self::ChecklistDuplicate => "There must be exactly one Checklist section",
            Self::ChecklistMarker => "The checklist must start with the agent-managed marker",
            Self::ChecklistItem => "A checklist line is not a valid item",
            Self::ChecklistIds => "Checklist ids must be unique and ascending",
            Self::ChecklistCount => "A checklist needs 1 to 30 items",
            Self::ChecklistForbidden => "This file must not have a checklist",
            Self::PlanMissing => "The folder has no plan.md",
            Self::FileUnreadable => "The file could not be read",
        }
    }
}

/// A validation failure with the 1-based line it was found on, when known.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlanError {
    pub code: PlanErrorCode,
    pub line: Option<usize>,
}

impl PlanError {
    pub(crate) const fn new(code: PlanErrorCode) -> Self {
        Self { code, line: None }
    }

    pub(crate) const fn at(code: PlanErrorCode, line: usize) -> Self {
        Self {
            code,
            line: Some(line),
        }
    }

    /// Short reason for the card, for example `The status is not allowed (line 5)`.
    pub fn reason(&self) -> String {
        match self.line {
            Some(line) => format!("{} (line {line})", self.code.message()),
            None => self.code.message().to_string(),
        }
    }
}

impl std::fmt::Display for PlanError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.reason())
    }
}

impl std::error::Error for PlanError {}

/// Split text into lines on `\n` only, dropping one trailing `\r` per line.
/// Both implementations split this way so odd Unicode separators never count.
pub(crate) fn split_lines(text: &str) -> Vec<&str> {
    text.split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect()
}

/// Parse file `name` of plan folder `folder` as the file cache hands it over:
/// `None` is a file that is too large or not text.
pub(crate) fn parse_plan_text(
    folder: &str,
    name: &str,
    text: Option<&str>,
) -> Result<PlanDocument, PlanError> {
    match text {
        Some(text) => PlanDocument::parse(folder, name, text),
        None => Err(PlanError::new(PlanErrorCode::FileUnreadable)),
    }
}

/// `[a-z0-9-]{1,40}`
pub(crate) fn valid_slug_part(value: &str) -> bool {
    (1..=MAX_SLUG_CHARS).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// `[1-9][0-9]{0,8}`
pub(crate) fn valid_key_number(value: &str) -> bool {
    (1..=9).contains(&value.len())
        && !value.starts_with('0')
        && value.bytes().all(|byte| byte.is_ascii_digit())
}
