//! The board read model: what `plan_board_list` returns.
//!
//! The wire format is `snake_case`. No field carries a path, worktree, or
//! branch: a plan is identified by its folder name and header alone.

use serde::Serialize;

use super::scan::{ScannedFile, ScannedPlan};
use super::{derive_lane, FileKind, Meta, PlanDocument, PlanStatus};
use crate::exec::review::view::ReviewDigest;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlanChecklistItem {
    pub id: String,
    pub text: String,
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlanChecklistView {
    pub done: usize,
    pub total: usize,
    pub items: Vec<PlanChecklistItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlanFile {
    /// `technical-prd-01-port-config.md`
    pub name: String,
    /// `Plan`, `Request`, `Tech PRD 1`, `Design PRD 1`, or `Decision`.
    pub label: String,
    /// The file's slug in words, `Port config`, or `None` for plan and request.
    pub topic: Option<String>,
    pub kind: String,
    /// `None` for `request.md` and for a file whose header is invalid.
    pub status: Option<String>,
    /// Changes whenever the file does, so an open reader knows to reload.
    pub revision: String,
    pub checklist: Option<PlanChecklistView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlanBoardItem {
    pub folder: String,
    pub id: String,
    pub kind: String,
    pub lane: String,
    pub invalid_reason: Option<String>,
    pub title: String,
    pub summary: String,
    pub updated_at: String,
    /// The chat of the local Loop that owns this folder, filled by the store.
    pub thread_id: Option<String>,
    /// The harness of the chat that first wrote this plan, filled by the store.
    pub author_harness_id: Option<String>,
    /// The chat whose worktree holds the copy the board shows, filled by the
    /// store. "Open in editor" opens the plan there, so a person edits exactly
    /// the copy they see, which is also the copy that chat's agent reads.
    pub workspace_thread_id: Option<String>,
    pub checklist_done: usize,
    pub checklist_total: usize,
    pub files: Vec<PlanFile>,
    /// The newest review naming this plan, filled by the store.
    pub latest_review: Option<ReviewDigest>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlanBoard {
    pub project_name: String,
    pub items: Vec<PlanBoardItem>,
    pub truncated: bool,
}

/// Project one scanned plan onto its board card.
///
/// An invalid `plan.md` still yields a card in Drafting: the title is the
/// folder name, the summary is empty, and the reason says what to fix.
pub fn board_item(plan: &ScannedPlan) -> PlanBoardItem {
    let (lane, error) = derive_lane(&plan.plan);
    let header = plan
        .plan
        .as_ref()
        .ok()
        .and_then(|document| match &document.meta {
            Meta::Plan(header) => Some(header),
            _ => None,
        });
    let files: Vec<PlanFile> = plan.files.iter().map(plan_file).collect();
    let (done, total) = files
        .iter()
        .filter_map(|file| file.checklist.as_ref())
        .fold((0, 0), |(done, total), list| {
            (done + list.done, total + list.total)
        });
    PlanBoardItem {
        folder: plan.folder.clone(),
        id: plan.id.clone(),
        kind: header
            .map_or("feature", |header| header.kind.as_str())
            .to_string(),
        lane: lane.as_str().to_string(),
        invalid_reason: error.map(|error| error.reason()),
        title: header.map_or_else(|| plan.folder.clone(), |header| header.title.clone()),
        summary: header
            .map(|header| header.summary.clone())
            .unwrap_or_default(),
        updated_at: header
            .map(|header| header.updated.clone())
            .unwrap_or_default(),
        thread_id: None,
        author_harness_id: None,
        workspace_thread_id: None,
        checklist_done: done,
        checklist_total: total,
        files,
        latest_review: None,
    }
}

fn plan_file(file: &ScannedFile) -> PlanFile {
    let document = file.document.as_ref().ok();
    PlanFile {
        name: file.name.clone(),
        label: file_label(&file.kind),
        topic: file_topic(&file.name, &file.kind),
        kind: kind_name(&file.kind, document),
        status: document
            .and_then(PlanDocument::status)
            .map(|status: PlanStatus| status.as_str().to_string()),
        revision: file.revision.clone(),
        checklist: document
            .and_then(|document| document.checklist.as_ref())
            .map(|list| PlanChecklistView {
                done: list.done_count(),
                total: list.total(),
                items: list
                    .items
                    .iter()
                    .map(|item| PlanChecklistItem {
                        id: item.id(),
                        text: item.text.clone(),
                        done: item.done,
                    })
                    .collect(),
            }),
    }
}

/// What a person calls the file: `Tech PRD 1`, not `technical-prd-01`.
fn file_label(kind: &FileKind) -> String {
    let number = |value: &str| match value.trim_start_matches('0') {
        "" => "0".to_string(),
        trimmed => trimmed.to_string(),
    };
    match kind {
        FileKind::Plan => "Plan".to_string(),
        FileKind::Request => "Request".to_string(),
        FileKind::TechnicalPrd { number: n } => format!("Tech PRD {}", number(n)),
        FileKind::DesignPrd { number: n } => format!("Design PRD {}", number(n)),
        FileKind::Decision => "Decision".to_string(),
    }
}

/// The slug after the kind prefix, in words: `port-config` becomes `Port config`.
fn file_topic(name: &str, kind: &FileKind) -> Option<String> {
    let stem = name.strip_suffix(".md")?;
    let slug = match kind {
        FileKind::Plan | FileKind::Request => return None,
        // `technical-prd-01-` and `design-prd-01-`: skip the prefix and number.
        FileKind::TechnicalPrd { .. } => stem.get("technical-prd-01-".len()..)?,
        FileKind::DesignPrd { .. } => stem.get("design-prd-01-".len()..)?,
        FileKind::Decision => stem.strip_prefix("decision-")?,
    };
    let words = slug
        .split('-')
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut characters = words.chars();
    let first = characters.next()?;
    Some(first.to_uppercase().chain(characters).collect())
}

fn kind_name(kind: &FileKind, document: Option<&PlanDocument>) -> String {
    match kind {
        FileKind::Plan => document
            .and_then(PlanDocument::plan_kind)
            .map_or("feature", |kind| kind.as_str())
            .to_string(),
        FileKind::Request => "request".to_string(),
        FileKind::TechnicalPrd { .. } => "technical-prd".to_string(),
        FileKind::DesignPrd { .. } => "design-prd".to_string(),
        FileKind::Decision => "decision".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_get_human_labels_and_topics() {
        let cases = [
            ("plan.md", "Plan", None),
            ("request.md", "Request", None),
            (
                "technical-prd-01-port-config.md",
                "Tech PRD 1",
                Some("Port config"),
            ),
            (
                "design-prd-12-card-layout.md",
                "Design PRD 12",
                Some("Card layout"),
            ),
            ("design-prd-00-x.md", "Design PRD 0", Some("X")),
            ("decision-pick-queue.md", "Decision", Some("Pick queue")),
        ];
        for (name, label, topic) in cases {
            let kind = super::super::parse_file_name(name).unwrap();
            assert_eq!(file_label(&kind), label, "{name}");
            assert_eq!(file_topic(name, &kind).as_deref(), topic, "{name}");
        }
    }
}
