//! What the review queries return. The wire format is `snake_case`. A finding
//! location is a repository-relative file path, never a checkout path.

use std::collections::HashMap;

use serde::Serialize;

use super::scan::ScannedReport;
use super::{Finding, ReviewReport};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReviewFindingView {
    /// `R1`
    pub id: String,
    /// `high`, `medium`, or `low`.
    pub severity: String,
    pub title: String,
    pub resolved: bool,
    /// Repository-relative file the finding points at.
    pub path: Option<String>,
    pub line: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReviewReportView {
    /// `<id>.md`, the file under `.exec/reviews/`.
    pub file: String,
    pub id: String,
    /// Changes whenever the file does.
    pub revision: String,
    /// Why the file is not a valid report. When set, the fields below are empty.
    pub invalid_reason: Option<String>,
    pub plan_folder: Option<String>,
    pub reviewer: String,
    pub reviewed_at: String,
    pub summary: String,
    pub open_count: usize,
    pub findings: Vec<ReviewFindingView>,
}

/// The newest review of one plan, for its board card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReviewDigest {
    pub id: String,
    pub reviewed_at: String,
    pub open_count: usize,
    pub total_count: usize,
}

pub fn report_view(scanned: &ScannedReport) -> ReviewReportView {
    let mut view = ReviewReportView {
        file: scanned.name.clone(),
        id: scanned.id.clone(),
        revision: scanned.revision.clone(),
        invalid_reason: None,
        plan_folder: None,
        reviewer: String::new(),
        reviewed_at: String::new(),
        summary: String::new(),
        open_count: 0,
        findings: Vec::new(),
    };
    match &scanned.report {
        Ok(report) => {
            view.plan_folder = report.plan.clone();
            view.reviewer = report.reviewer.clone();
            view.reviewed_at = report.reviewed.clone();
            view.summary = report.summary.clone();
            view.open_count = report.open_count();
            view.findings = report.findings.iter().map(finding_view).collect();
        }
        Err(error) => view.invalid_reason = Some(error.reason()),
    }
    view
}

fn finding_view(finding: &Finding) -> ReviewFindingView {
    ReviewFindingView {
        id: finding.id(),
        severity: finding.severity.as_str().to_string(),
        title: finding.title.clone(),
        resolved: finding.resolved,
        path: finding
            .location
            .as_ref()
            .map(|location| location.path.clone()),
        line: finding.location.as_ref().and_then(|location| location.line),
    }
}

/// Plan folder to its newest valid review. A newer review re-checks every
/// earlier finding, so only the newest one counts.
pub fn newest_by_plan(reports: &[ScannedReport]) -> HashMap<String, ReviewDigest> {
    let mut digests = HashMap::new();
    // `reports` is newest first, so the first report seen per plan wins.
    for report in reports
        .iter()
        .filter_map(|scanned| scanned.report.as_ref().ok())
    {
        if let Some(plan) = &report.plan {
            digests
                .entry(plan.clone())
                .or_insert_with(|| digest(report));
        }
    }
    digests
}

fn digest(report: &ReviewReport) -> ReviewDigest {
    ReviewDigest {
        id: report.id.clone(),
        reviewed_at: report.reviewed.clone(),
        open_count: report.open_count(),
        total_count: report.findings.len(),
    }
}
