//! Read-only review report queries, for a workspace and for a plan.
//!
//! The database supplies the checkouts and which plan a chat is building. The
//! report files supply everything else. No path leaves this module.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use super::super::checkouts::{artifact_storage, ArtifactQueryError};
use super::super::Store;
use crate::exec::plan::parse_folder_name;
use crate::exec::review::scan::{report_names, scan_reviews};
use crate::exec::review::view::{report_view, ReviewReportView};

/// Most reports one query returns, newest first.
const MAX_LISTED_REPORTS: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WorkspaceReviews {
    /// The plan this chat is building, so a new review can name it.
    pub plan_folder: Option<String>,
    pub reports: Vec<ReviewReportView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlanReviews {
    pub reports: Vec<ReviewReportView>,
}

/// The chat's checkout, and the plan of its newest Run that has one.
const WORKSPACE_QUERY: &str = "
  SELECT COALESCE(thread.worktree_path, repository.path),
    (SELECT goal.plan_folder
     FROM runs AS run
     JOIN goals AS goal ON goal.id = run.goal_id
     WHERE run.thread_id = thread.id AND run.user_id = thread.user_id
       AND goal.repository_id = thread.repository_id
       AND goal.plan_folder IS NOT NULL AND goal.archived_at_ms IS NULL
     ORDER BY run.created_at_ms DESC, run.id DESC
     LIMIT 1)
  FROM threads AS thread
  JOIN repositories AS repository ON repository.id = thread.repository_id
  WHERE thread.id = ?1 AND thread.user_id = ?2 AND thread.repository_id = ?3
    AND thread.kind = 'repository' AND thread.state = 'active'
    AND thread.deleted_at IS NULL";

impl Store {
    /// The reviews written in one chat's checkout, newest first.
    ///
    /// A worktree starts with every report its base branch already had. Those
    /// belong to earlier work, so a report that the repository's own checkout
    /// also holds is left out, unless the chat works in that checkout.
    pub fn workspace_reviews(
        &self,
        user_id: &str,
        repository_id: &str,
        thread_id: &str,
    ) -> Result<WorkspaceReviews, ArtifactQueryError> {
        let project = self.artifact_project(user_id, repository_id)?;
        let (checkout, plan_folder) = self.review_workspace(user_id, repository_id, thread_id)?;
        let root = &project.checkouts.paths[0];
        let inherited = if same_directory(&checkout, root) {
            BTreeSet::new()
        } else {
            report_names(root)
        };
        let reports = scan_reviews(&[checkout])
            .reports
            .iter()
            .filter(|scanned| !inherited.contains(&scanned.name))
            .take(MAX_LISTED_REPORTS)
            .map(report_view)
            .collect();
        Ok(WorkspaceReviews {
            plan_folder,
            reports,
        })
    }

    /// The valid reviews that name one plan, from every checkout, newest first.
    pub fn plan_reviews(
        &self,
        user_id: &str,
        repository_id: &str,
        folder: &str,
    ) -> Result<PlanReviews, ArtifactQueryError> {
        parse_folder_name(folder).map_err(|_| ArtifactQueryError::InvalidArgument)?;
        let project = self.artifact_project(user_id, repository_id)?;
        let reports = scan_reviews(&project.checkouts.paths)
            .reports
            .iter()
            .filter(|scanned| {
                scanned
                    .report
                    .as_ref()
                    .is_ok_and(|report| report.plan.as_deref() == Some(folder))
            })
            .take(MAX_LISTED_REPORTS)
            .map(report_view)
            .collect();
        Ok(PlanReviews { reports })
    }

    fn review_workspace(
        &self,
        user_id: &str,
        repository_id: &str,
        thread_id: &str,
    ) -> Result<(PathBuf, Option<String>), ArtifactQueryError> {
        let connection = self.lock_connection().map_err(artifact_storage)?;
        connection
            .query_row(
                WORKSPACE_QUERY,
                params![thread_id, user_id, repository_id],
                |row| Ok((PathBuf::from(row.get::<_, String>(0)?), row.get(1)?)),
            )
            .optional()
            .map_err(artifact_storage)?
            .ok_or(ArtifactQueryError::WorkspaceUnavailable)
    }
}

/// Whether two paths name one directory, comparing resolved paths when both
/// resolve, so a trailing slash or a link never splits one checkout in two.
fn same_directory(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}
