//! One plan file: header, checklist, and the rules that bind them.

use super::checklist::{parse_checklist, Checklist};
use super::header::{
    parse_doc_header, parse_plan_header, DocHeader, DocKind, PlanHeader, PlanKind, PlanStatus,
};
use super::{valid_key_number, valid_slug_part, PlanError, PlanErrorCode};

/// The allowed file names in a plan folder. Any other name is ignored by the
/// scanner and is an error here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileKind {
    Plan,
    Request,
    TechnicalPrd { number: String },
    DesignPrd { number: String },
    Decision,
}

/// Validate a folder name, `EXE-<n>-<slug>`, and return its id (`EXE-<n>`).
pub fn parse_folder_name(folder: &str) -> Result<&str, PlanError> {
    let invalid = PlanError::new(PlanErrorCode::FolderName);
    let rest = folder.strip_prefix("EXE-").ok_or(invalid)?;
    let (number, slug) = rest.split_once('-').ok_or(invalid)?;
    if !valid_key_number(number) || !valid_slug_part(slug) {
        return Err(invalid);
    }
    Ok(&folder[.."EXE-".len() + number.len()])
}

/// Classify an allowed file name.
pub fn parse_file_name(name: &str) -> Result<FileKind, PlanError> {
    let invalid = PlanError::new(PlanErrorCode::FileName);
    let stem = name.strip_suffix(".md").ok_or(invalid)?;
    match stem {
        "plan" => return Ok(FileKind::Plan),
        "request" => return Ok(FileKind::Request),
        _ => {}
    }
    if let Some(slug) = stem.strip_prefix("decision-") {
        return valid_slug_part(slug)
            .then_some(FileKind::Decision)
            .ok_or(invalid);
    }
    let numbered = |prefix: &str| -> Option<String> {
        let rest = stem.strip_prefix(prefix)?;
        let (number, slug) = rest.split_at_checked(2)?;
        let slug = slug.strip_prefix('-')?;
        (number.bytes().all(|byte| byte.is_ascii_digit()) && valid_slug_part(slug))
            .then(|| number.to_string())
    };
    if let Some(number) = numbered("technical-prd-") {
        return Ok(FileKind::TechnicalPrd { number });
    }
    if let Some(number) = numbered("design-prd-") {
        return Ok(FileKind::DesignPrd { number });
    }
    Err(invalid)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Meta {
    /// `request.md` is host-owned and has no header.
    Request,
    Plan(PlanHeader),
    Doc(DocHeader),
}

/// A fully validated plan file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanDocument {
    pub file: FileKind,
    pub meta: Meta,
    pub checklist: Option<Checklist>,
}

impl PlanDocument {
    /// Validate one file of the plan folder `folder`.
    ///
    /// The folder name supplies the id every header must repeat. The first
    /// error found is returned, in a fixed order shared with the driver.
    pub fn parse(folder: &str, file_name: &str, text: &str) -> Result<Self, PlanError> {
        let folder_id = parse_folder_name(folder)?;
        let file = parse_file_name(file_name)?;
        let (meta, checklist_allowed) = match &file {
            FileKind::Request => {
                return Ok(Self {
                    file,
                    meta: Meta::Request,
                    checklist: None,
                })
            }
            FileKind::Plan => {
                let header = parse_plan_header(text, folder_id)?;
                let allowed = header.kind.has_checklist();
                (Meta::Plan(header), allowed)
            }
            FileKind::TechnicalPrd { .. } => (
                Meta::Doc(parse_doc_header(text, folder_id, DocKind::TechnicalPrd)?),
                true,
            ),
            FileKind::DesignPrd { .. } => (
                Meta::Doc(parse_doc_header(text, folder_id, DocKind::DesignPrd)?),
                true,
            ),
            FileKind::Decision => (
                Meta::Doc(parse_doc_header(text, folder_id, DocKind::Decision)?),
                false,
            ),
        };
        let checklist = parse_checklist(text)?;
        match (&checklist, checklist_allowed) {
            (None, true) => return Err(PlanError::new(PlanErrorCode::ChecklistMissing)),
            (Some(_), false) => return Err(PlanError::new(PlanErrorCode::ChecklistForbidden)),
            _ => {}
        }
        Ok(Self {
            file,
            meta,
            checklist,
        })
    }

    pub fn id(&self) -> Option<&str> {
        match &self.meta {
            Meta::Request => None,
            Meta::Plan(header) => Some(&header.id),
            Meta::Doc(header) => Some(&header.id),
        }
    }

    pub fn status(&self) -> Option<PlanStatus> {
        match &self.meta {
            Meta::Request => None,
            Meta::Plan(header) => Some(header.status),
            Meta::Doc(header) => Some(header.status),
        }
    }

    pub fn updated(&self) -> Option<&str> {
        match &self.meta {
            Meta::Request => None,
            Meta::Plan(header) => Some(&header.updated),
            Meta::Doc(header) => Some(&header.updated),
        }
    }

    pub fn plan_kind(&self) -> Option<PlanKind> {
        match &self.meta {
            Meta::Plan(header) => Some(header.kind),
            _ => None,
        }
    }
}

/// The board lane for a plan, derived from `plan.md` alone.
///
/// An invalid `plan.md` stays visible in Drafting with the reason, so a hand
/// edit that breaks the header never makes a plan disappear.
pub fn derive_lane(plan: &Result<PlanDocument, PlanError>) -> (PlanStatus, Option<PlanError>) {
    match plan {
        Ok(document) => (document.status().unwrap_or(PlanStatus::Drafting), None),
        Err(error) => (PlanStatus::Drafting, Some(*error)),
    }
}
