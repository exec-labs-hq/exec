//! Read-only Plan Board queries.
//!
//! The database supplies the project's checkouts and which local Goal owns
//! which plan folder. The plan files supply everything else. No path,
//! worktree, or branch leaves this module.

use std::collections::HashMap;
use std::path::PathBuf;

use rusqlite::params;

use super::super::checkouts::{
    artifact_storage, repository_checkouts, ArtifactQueryError, Checkouts,
};
use super::super::Store;
use crate::exec::plan::board::{board_item, PlanBoard};
use crate::exec::plan::scan::{locate_folder, read_plan_file, scan_checkouts};
use crate::exec::plan::{parse_file_name, parse_folder_name};
use crate::exec::review::scan::scan_reviews;
use crate::exec::review::view::newest_by_plan;

pub(super) struct Project {
    pub(super) name: String,
    pub(super) checkouts: Checkouts,
}

/// The chat of the newest Run that still has an open chat, per plan folder.
const PLAN_CHAT_QUERY: &str = "
  SELECT goal.plan_folder,
    (SELECT run.thread_id
     FROM runs AS run
     JOIN threads AS thread
       ON thread.id = run.thread_id AND thread.state = 'active' AND thread.deleted_at IS NULL
     WHERE run.goal_id = goal.id
     ORDER BY run.created_at_ms DESC, run.id DESC
     LIMIT 1)
  FROM goals AS goal
  WHERE goal.user_id = ?1 AND goal.repository_id = ?2 AND goal.plan_folder IS NOT NULL";

impl Store {
    /// One card per plan folder in the project, newest first.
    pub fn plan_board(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<PlanBoard, ArtifactQueryError> {
        let project = self.plan_project(user_id, repository_id)?;
        let chats = self.plan_chats(user_id, repository_id)?;
        let scan = scan_checkouts(&project.checkouts.paths);
        let reviews = newest_by_plan(&scan_reviews(&project.checkouts.paths).reports);
        let items = scan
            .plans
            .iter()
            .map(|plan| {
                let mut item = board_item(plan);
                item.thread_id = chats.get(&item.folder).cloned().flatten();
                item.workspace_thread_id = project.checkouts.threads[plan.checkout].clone();
                item.latest_review = reviews.get(&item.folder).cloned();
                item
            })
            .collect();
        Ok(PlanBoard {
            project_name: project.name,
            items,
            truncated: scan.truncated,
        })
    }

    /// The text of one allowed file of one plan folder, from the copy the board shows.
    pub fn plan_file(
        &self,
        user_id: &str,
        repository_id: &str,
        folder: &str,
        file: &str,
    ) -> Result<String, ArtifactQueryError> {
        let directory = self.plan_folder_directory(user_id, repository_id, folder, file)?;
        read_plan_file(&directory, file).map_err(|_| ArtifactQueryError::FileUnavailable)
    }

    fn plan_folder_directory(
        &self,
        user_id: &str,
        repository_id: &str,
        folder: &str,
        file: &str,
    ) -> Result<PathBuf, ArtifactQueryError> {
        if parse_folder_name(folder).is_err() || parse_file_name(file).is_err() {
            return Err(ArtifactQueryError::InvalidArgument);
        }
        let project = self.plan_project(user_id, repository_id)?;
        locate_folder(&project.checkouts.paths, folder).ok_or(ArtifactQueryError::FileUnavailable)
    }

    pub(super) fn plan_project(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Project, ArtifactQueryError> {
        let connection = self.lock_connection().map_err(artifact_storage)?;
        let name: String = connection
            .query_row(
                "SELECT name FROM repositories
                 WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL",
                params![repository_id, user_id],
                |row| row.get(0),
            )
            .map_err(|_| ArtifactQueryError::RepositoryUnavailable)?;
        let checkouts =
            repository_checkouts(&connection, repository_id).map_err(artifact_storage)?;
        Ok(Project { name, checkouts })
    }

    /// Plan folder to the chat of the local Goal that reserved it. Folders
    /// from other people's Goals, even with the same key, have no entry.
    fn plan_chats(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<HashMap<String, Option<String>>, ArtifactQueryError> {
        let connection = self.lock_connection().map_err(artifact_storage)?;
        let mut statement = connection
            .prepare(PLAN_CHAT_QUERY)
            .map_err(artifact_storage)?;
        let rows = statement
            .query_map(params![user_id, repository_id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(artifact_storage)?
            .collect::<Result<HashMap<_, _>, _>>()
            .map_err(artifact_storage)?;
        Ok(rows)
    }
}
