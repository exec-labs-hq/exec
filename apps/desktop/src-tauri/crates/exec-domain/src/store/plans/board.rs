//! Read-only Plan Board queries.
//!
//! The database supplies the project's checkouts and which local chat wrote
//! which plan folder. The plan files supply everything else. No path,
//! worktree, or branch leaves this module.

use std::collections::HashMap;
use std::path::PathBuf;

use rusqlite::params;

use super::super::checkouts::{artifact_storage, ArtifactQueryError};
use super::super::Store;
use crate::exec::plan::board::{board_item, PlanBoard};
use crate::exec::plan::scan::{locate_folder, read_plan_file, scan_checkouts};
use crate::exec::plan::{parse_file_name, parse_folder_name};
use crate::exec::review::scan::scan_reviews;
use crate::exec::review::view::newest_by_plan;

/// The newest chat that still has an open thread, per plan folder.
const PLAN_CHAT_QUERY: &str = "
  SELECT session.plan_folder,
    (SELECT newer.thread_id
     FROM plan_sessions AS newer
     JOIN threads AS thread
       ON thread.id = newer.thread_id AND thread.state = 'active' AND thread.deleted_at IS NULL
     WHERE newer.user_id = session.user_id AND newer.repository_id = session.repository_id
       AND newer.plan_folder = session.plan_folder
     ORDER BY newer.created_at_ms DESC, newer.conversation_id DESC
     LIMIT 1)
  FROM plan_sessions AS session
  WHERE session.user_id = ?1 AND session.repository_id = ?2
  GROUP BY session.plan_folder";

/// The harness of the first chat that wrote each plan folder. Unlike the chat
/// above, it survives that chat being closed: the author does not change.
const PLAN_AUTHOR_QUERY: &str = "
  SELECT session.plan_folder,
    (SELECT conversation.harness_id
     FROM plan_sessions AS first
     JOIN conversations AS conversation
       ON conversation.id = first.conversation_id AND conversation.user_id = first.user_id
     WHERE first.user_id = session.user_id AND first.repository_id = session.repository_id
       AND first.plan_folder = session.plan_folder
     ORDER BY first.created_at_ms ASC, first.conversation_id ASC
     LIMIT 1)
  FROM plan_sessions AS session
  WHERE session.user_id = ?1 AND session.repository_id = ?2
  GROUP BY session.plan_folder";

impl Store {
    /// One card per plan folder in the project, newest first.
    pub fn plan_board(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<PlanBoard, ArtifactQueryError> {
        let project = self.artifact_project(user_id, repository_id)?;
        let chats = self.plan_folder_values(PLAN_CHAT_QUERY, user_id, repository_id)?;
        let authors = self.plan_folder_values(PLAN_AUTHOR_QUERY, user_id, repository_id)?;
        let scan = scan_checkouts(&project.checkouts.paths);
        let reviews = newest_by_plan(&scan_reviews(&project.checkouts.paths).reports);
        let items = scan
            .plans
            .iter()
            .map(|plan| {
                let mut item = board_item(plan);
                item.thread_id = chats.get(&item.folder).cloned().flatten();
                item.author_harness_id = authors.get(&item.folder).cloned().flatten();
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
        let project = self.artifact_project(user_id, repository_id)?;
        locate_folder(&project.checkouts.paths, folder).ok_or(ArtifactQueryError::FileUnavailable)
    }

    /// Plan folder to one value of the session that wrote it, as chosen by
    /// `query`. Folders from other people's sessions, even with the same key,
    /// have no entry.
    fn plan_folder_values(
        &self,
        query: &str,
        user_id: &str,
        repository_id: &str,
    ) -> Result<HashMap<String, Option<String>>, ArtifactQueryError> {
        let connection = self.lock_connection().map_err(artifact_storage)?;
        let mut statement = connection
            .prepare(query)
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
