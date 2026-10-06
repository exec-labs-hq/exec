//! Shared read model for the project's checkouts and file-query failures.
//!
//! Plans and Reviews both read committed files from a repository's checkouts.
//! Neither area owns this module, so neither depends on the other.

use std::fmt;
use std::path::PathBuf;

use rusqlite::{params, Connection};

use super::Store;
use crate::exec::plan::MAX_CHECKOUTS;

/// Why a plan or review file query failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArtifactQueryError {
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

impl fmt::Display for ArtifactQueryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::RepositoryUnavailable => formatter.write_str("Repository is unavailable."),
            Self::InvalidArgument => formatter.write_str("Plan argument is not valid."),
            Self::FileUnavailable => formatter.write_str("Plan file is unavailable."),
            Self::WorkspaceUnavailable => formatter.write_str("Workspace is unavailable."),
            Self::Storage(detail) => write!(formatter, "Artifact storage failed: {detail}"),
        }
    }
}

impl std::error::Error for ArtifactQueryError {}

pub(crate) fn artifact_storage(error: impl fmt::Display) -> ArtifactQueryError {
    ArtifactQueryError::Storage(error.to_string())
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

/// A repository the caller owns, with its display name and checkouts.
pub(crate) struct Project {
    pub(crate) name: String,
    pub(crate) checkouts: Checkouts,
}

impl Store {
    pub(crate) fn artifact_project(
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
}
