//! Read-only Plan Board queries.
//!
//! The database supplies the project's checkouts and which local Goal owns
//! which plan folder. The plan files supply everything else. No path,
//! worktree, or branch leaves this module.

use std::collections::HashMap;
use std::fmt;
use std::path::PathBuf;

use rusqlite::{params, Connection};

use super::super::Store;
use crate::exec::plan::board::{board_item, PlanBoard};
use crate::exec::plan::scan::{locate_folder, read_plan_file, scan_checkouts};
use crate::exec::plan::{parse_file_name, parse_folder_name, MAX_CHECKOUTS};
use crate::exec::review::scan::scan_reviews;
use crate::exec::review::view::newest_by_plan;

/// Why a Plan Board query failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlanQueryError {
    /// The repository does not exist or belongs to someone else.
    RepositoryUnavailable,
    /// A folder or file argument is not a valid plan name.
    InvalidArgument,
    /// No checkout holds that file as a regular, readable file.
    FileUnavailable,
    /// The chat does not exist, is not active, or is not in that repository.
    WorkspaceUnavailable,
    /// The database failed. The text is for logs only.
    Storage(String),
}

impl fmt::Display for PlanQueryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::RepositoryUnavailable => formatter.write_str("Repository is unavailable."),
            Self::InvalidArgument => formatter.write_str("Plan argument is not valid."),
            Self::FileUnavailable => formatter.write_str("Plan file is unavailable."),
            Self::WorkspaceUnavailable => formatter.write_str("Workspace is unavailable."),
            Self::Storage(detail) => write!(formatter, "Plan storage failed: {detail}"),
        }
    }
}

impl std::error::Error for PlanQueryError {}

pub(super) fn storage(error: impl fmt::Display) -> PlanQueryError {
    PlanQueryError::Storage(error.to_string())
}

pub(super) struct Project {
    pub(super) name: String,
    pub(super) checkouts: Checkouts,
}

/// A repository's checkouts: its own path first, then each active worktree,
/// each with the most recently active chat that works in it.
pub(crate) struct Checkouts {
    pub(crate) paths: Vec<PathBuf>,
    pub(crate) threads: Vec<Option<String>>,
}

/// The repository path and every active worktree, at most 64, from one query.
/// `MAX(last_active)` picks, per path, the most recently active chat.
pub(crate) fn repository_checkouts(
    connection: &Connection,
    repository_id: &str,
) -> Result<Checkouts, rusqlite::Error> {
    let root: String = connection.query_row(
        "SELECT path FROM repositories WHERE id = ?1",
        params![repository_id],
        |row| row.get(0),
    )?;
    let mut statement = connection.prepare(
        "SELECT worktree_path, id, MAX(last_active) FROM threads
         WHERE repository_id = ?1 AND kind = 'repository'
           AND state = 'active' AND deleted_at IS NULL AND worktree_path IS NOT NULL
         GROUP BY worktree_path ORDER BY worktree_path LIMIT ?2",
    )?;
    let rows = statement
        .query_map(params![repository_id, MAX_CHECKOUTS as i64], |row| {
            Ok((
                PathBuf::from(row.get::<_, String>(0)?),
                row.get::<_, String>(1)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let root = PathBuf::from(root);
    let root_thread = rows
        .iter()
        .find(|(path, _)| *path == root)
        .map(|(_, id)| id.clone());
    let mut checkouts = Checkouts {
        paths: vec![root.clone()],
        threads: vec![root_thread],
    };
    for (path, thread) in rows.into_iter().filter(|(path, _)| *path != root) {
        checkouts.paths.push(path);
        checkouts.threads.push(Some(thread));
    }
    checkouts.paths.truncate(MAX_CHECKOUTS);
    checkouts.threads.truncate(MAX_CHECKOUTS);
    Ok(checkouts)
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
    ) -> Result<PlanBoard, PlanQueryError> {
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
    ) -> Result<String, PlanQueryError> {
        let directory = self.plan_folder_directory(user_id, repository_id, folder, file)?;
        read_plan_file(&directory, file).map_err(|_| PlanQueryError::FileUnavailable)
    }

    fn plan_folder_directory(
        &self,
        user_id: &str,
        repository_id: &str,
        folder: &str,
        file: &str,
    ) -> Result<PathBuf, PlanQueryError> {
        if parse_folder_name(folder).is_err() || parse_file_name(file).is_err() {
            return Err(PlanQueryError::InvalidArgument);
        }
        let project = self.plan_project(user_id, repository_id)?;
        locate_folder(&project.checkouts.paths, folder).ok_or(PlanQueryError::FileUnavailable)
    }

    pub(super) fn plan_project(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Project, PlanQueryError> {
        let connection = self.lock_connection().map_err(storage)?;
        let name: String = connection
            .query_row(
                "SELECT name FROM repositories
                 WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL",
                params![repository_id, user_id],
                |row| row.get(0),
            )
            .map_err(|_| PlanQueryError::RepositoryUnavailable)?;
        let checkouts = repository_checkouts(&connection, repository_id).map_err(storage)?;
        Ok(Project { name, checkouts })
    }

    /// Plan folder to the chat of the local Goal that reserved it. Folders
    /// from other people's Goals, even with the same key, have no entry.
    fn plan_chats(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<HashMap<String, Option<String>>, PlanQueryError> {
        let connection = self.lock_connection().map_err(storage)?;
        let mut statement = connection.prepare(PLAN_CHAT_QUERY).map_err(storage)?;
        let rows = statement
            .query_map(params![user_id, repository_id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(storage)?
            .collect::<Result<HashMap<_, _>, _>>()
            .map_err(storage)?;
        Ok(rows)
    }
}
