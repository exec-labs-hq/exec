//! Plan and doc headers: nine fixed lines between two `---` fences.

use super::{
    split_lines, valid_key_number, PlanError, PlanErrorCode, DOC_SCHEMA, MAX_SUMMARY_CHARS,
    MAX_TITLE_CHARS, PLAN_SCHEMA,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlanKind {
    Feature,
    Bug,
    Ideation,
    Decision,
}

impl PlanKind {
    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "feature" => Self::Feature,
            "bug" => Self::Bug,
            "ideation" => Self::Ideation,
            "decision" => Self::Decision,
            _ => return None,
        })
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Feature => "feature",
            Self::Bug => "bug",
            Self::Ideation => "ideation",
            Self::Decision => "decision",
        }
    }

    /// Whether `plan.md` of this kind carries a checklist (required) or must
    /// not (forbidden).
    pub const fn has_checklist(self) -> bool {
        matches!(self, Self::Feature | Self::Bug)
    }
}

/// Lane and status share one vocabulary: the lane is the `plan.md` status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum PlanStatus {
    Drafting,
    Planned,
    Approved,
    Building,
    Reviewing,
    Done,
}

impl PlanStatus {
    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "drafting" => Self::Drafting,
            "planned" => Self::Planned,
            "approved" => Self::Approved,
            "building" => Self::Building,
            "reviewing" => Self::Reviewing,
            "done" => Self::Done,
            _ => return None,
        })
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Drafting => "drafting",
            Self::Planned => "planned",
            Self::Approved => "approved",
            Self::Building => "building",
            Self::Reviewing => "reviewing",
            Self::Done => "done",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocKind {
    TechnicalPrd,
    DesignPrd,
    Decision,
}

impl DocKind {
    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "technical-prd" => Self::TechnicalPrd,
            "design-prd" => Self::DesignPrd,
            "decision" => Self::Decision,
            _ => return None,
        })
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::TechnicalPrd => "technical-prd",
            Self::DesignPrd => "design-prd",
            Self::Decision => "decision",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanHeader {
    pub id: String,
    pub kind: PlanKind,
    pub status: PlanStatus,
    pub title: String,
    pub summary: String,
    pub updated: String,
    /// Line 11, including its leading `> `.
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocHeader {
    pub id: String,
    pub kind: DocKind,
    pub status: PlanStatus,
    pub title: String,
    pub summary: String,
    pub updated: String,
}

/// What a header type allows. Every check runs in line order, so the first
/// error reported is the same in the Rust and Python implementations.
struct Rules<'a> {
    schema: &'a str,
    folder_id: &'a str,
    kinds: &'a [&'a str],
    /// Kind implied by the file name, for doc headers.
    expected_kind: Option<&'a str>,
}

/// Fields common to both header types, already validated.
struct Fields<'a> {
    id: &'a str,
    kind: &'a str,
    status: PlanStatus,
    title: &'a str,
    summary: &'a str,
    updated: &'a str,
}

const FIELD_KEYS: [&str; 7] = [
    "exec", "id", "kind", "status", "title", "summary", "updated",
];
const HEADER_LINES: usize = 9;
const KIND_LINE: usize = 4;
const STATUS_LINE: usize = 5;
const PLAN_KINDS: [&str; 4] = ["feature", "bug", "ideation", "decision"];
const DOC_KINDS: [&str; 3] = ["technical-prd", "design-prd", "decision"];

/// Parse and validate a `plan.md` header against its folder id.
pub fn parse_plan_header(text: &str, folder_id: &str) -> Result<PlanHeader, PlanError> {
    let lines = split_lines(text);
    let fields = read_fields(
        &lines,
        &Rules {
            schema: PLAN_SCHEMA,
            folder_id,
            kinds: &PLAN_KINDS,
            expected_kind: None,
        },
    )?;
    if lines.get(HEADER_LINES).copied() != Some("") {
        return Err(PlanError::at(PlanErrorCode::MissingBlankLine, 10));
    }
    let note = match lines.get(HEADER_LINES + 1) {
        Some(note) if note.starts_with("> ") => (*note).to_string(),
        _ => return Err(PlanError::at(PlanErrorCode::BadNote, 11)),
    };
    Ok(PlanHeader {
        id: fields.id.to_string(),
        kind: PlanKind::parse(fields.kind)
            .ok_or(PlanError::at(PlanErrorCode::BadKind, KIND_LINE))?,
        status: fields.status,
        title: fields.title.to_string(),
        summary: fields.summary.to_string(),
        updated: fields.updated.to_string(),
        note,
    })
}

/// Parse and validate a PRD or decision header. `expected` is the kind implied
/// by the file name. `approved` and `reviewing` are exclusive to `plan.md`.
pub fn parse_doc_header(
    text: &str,
    folder_id: &str,
    expected: DocKind,
) -> Result<DocHeader, PlanError> {
    let lines = split_lines(text);
    let fields = read_fields(
        &lines,
        &Rules {
            schema: DOC_SCHEMA,
            folder_id,
            kinds: &DOC_KINDS,
            expected_kind: Some(expected.as_str()),
        },
    )?;
    Ok(DocHeader {
        id: fields.id.to_string(),
        kind: expected,
        status: fields.status,
        title: fields.title.to_string(),
        summary: fields.summary.to_string(),
        updated: fields.updated.to_string(),
    })
}

/// Trim spaces and tabs only, so Unicode whitespace rules never differ
/// between the Rust and Python implementations.
fn trim_ascii_blank(value: &str) -> &str {
    value.trim_matches(|c| c == ' ' || c == '\t')
}

fn read_fields<'a>(lines: &[&'a str], rules: &Rules<'_>) -> Result<Fields<'a>, PlanError> {
    if lines.len() < HEADER_LINES || lines[0] != "---" || lines[HEADER_LINES - 1] != "---" {
        return Err(PlanError::at(PlanErrorCode::HeaderDelimiter, 1));
    }
    let mut values = [""; 7];
    for (index, key) in FIELD_KEYS.iter().enumerate() {
        let line = index + 2;
        let value = field_value(lines[index + 1], key)
            .ok_or(PlanError::at(PlanErrorCode::FieldOrder, line))?;
        if let Some(code) = value_error(key, value, rules) {
            return Err(PlanError::at(code, line));
        }
        values[index] = value;
    }
    Ok(Fields {
        id: values[1],
        kind: values[2],
        status: PlanStatus::parse(values[3])
            .ok_or(PlanError::at(PlanErrorCode::BadStatus, STATUS_LINE))?,
        title: values[4],
        summary: values[5],
        updated: values[6],
    })
}

/// The trimmed value of `key: value`, or `None` when the line is not that key.
pub(crate) fn field_value<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let value = line.strip_prefix(key)?.strip_prefix(':')?;
    if value.is_empty() {
        return Some("");
    }
    Some(trim_ascii_blank(value.strip_prefix(' ')?))
}

fn value_error(key: &str, value: &str, rules: &Rules<'_>) -> Option<PlanErrorCode> {
    match key {
        "exec" if value != rules.schema => Some(PlanErrorCode::BadSchema),
        "id" if !valid_id(value) => Some(PlanErrorCode::BadId),
        "id" if value != rules.folder_id => Some(PlanErrorCode::IdMismatch),
        "kind" if !rules.kinds.contains(&value) => Some(PlanErrorCode::BadKind),
        "kind" if rules.expected_kind.is_some_and(|kind| kind != value) => {
            Some(PlanErrorCode::KindMismatch)
        }
        "status" => match PlanStatus::parse(value) {
            None => Some(PlanErrorCode::BadStatus),
            Some(PlanStatus::Approved | PlanStatus::Reviewing) if rules.schema == DOC_SCHEMA => {
                Some(PlanErrorCode::BadStatus)
            }
            Some(_) => None,
        },
        "title" if !within(value, MAX_TITLE_CHARS) => Some(PlanErrorCode::BadTitle),
        "summary" if !within(value, MAX_SUMMARY_CHARS) => Some(PlanErrorCode::BadSummary),
        "updated" if !valid_updated(value) => Some(PlanErrorCode::BadUpdated),
        _ => None,
    }
}

pub(crate) fn within(value: &str, max: usize) -> bool {
    (1..=max).contains(&value.chars().count())
}

/// `EXE-[1-9][0-9]{0,8}`
pub(crate) fn valid_id(value: &str) -> bool {
    value.strip_prefix("EXE-").is_some_and(valid_key_number)
}

/// `\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z`
pub(crate) fn valid_updated(value: &str) -> bool {
    const SHAPE: &[u8; 20] = b"dddd-dd-ddTdd:dd:ddZ";
    value.len() == SHAPE.len()
        && value.bytes().zip(SHAPE).all(|(byte, shape)| match shape {
            b'd' => byte.is_ascii_digit(),
            literal => byte == *literal,
        })
}
