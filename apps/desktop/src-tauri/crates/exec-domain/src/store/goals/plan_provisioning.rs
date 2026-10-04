//! The committed plan folder of a Plan-mode Run: reserved once per Goal,
//! provisioned in the Run's worktree, and recovered on resume.

use std::path::PathBuf;

use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};
use crate::exec::goal::planning::{
    existing as existing_planning, new_folder_name, provision as provision_planning,
};
use crate::exec::plan::parse_folder_name;

struct PlanningLocation {
    worktree: PathBuf,
    goal_id: String,
    key: String,
    title: String,
    /// The folder this Goal reserved the first time it was provisioned.
    plan_folder: Option<String>,
}

const PLANNING_UNAVAILABLE: &str = "Run planning artifacts are unavailable.";

/// Native-resolved scope for one Plan-mode Run.
///
/// Neither value originates in the renderer or agent process. Callers use the
/// worktree only to publish the managed skill before the agent starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunPlanningArtifacts {
    pub worktree_path: String,
    pub directory: String,
}

impl Store {
    /// Provision the Planning-mode documents for an existing control Run.
    ///
    /// The original request is accepted only as document content. SQLite still
    /// chooses the worktree, Goal slug, and Run id, so a renderer or agent can
    /// never redirect a planning artifact to another checkout.
    pub fn provision_run_planning(
        &self,
        user_id: &str,
        run_id: &str,
        request: &str,
    ) -> Result<RunPlanningArtifacts, String> {
        self.materialize_run_artifacts(user_id, run_id)?;
        let location = self.planning_location(user_id, run_id)?;
        let folder = match location.plan_folder {
            Some(folder) => folder,
            None => {
                let candidate = new_folder_name(&location.worktree, &location.key, &location.title)
                    .map_err(|_| PLANNING_UNAVAILABLE.to_string())?;
                self.reserve_plan_folder(user_id, &location.goal_id, &location.key, &candidate)?
            }
        };
        provision_planning(&location.worktree, &folder, &location.title, request)
            .map(|directory| RunPlanningArtifacts {
                worktree_path: location.worktree.to_string_lossy().into_owned(),
                directory: directory.to_string_lossy().into_owned(),
            })
            .map_err(|_| PLANNING_UNAVAILABLE.to_string())
    }

    /// Record `candidate` as the Goal's plan folder unless one is already
    /// recorded, and return whichever is recorded. The first writer wins, so
    /// two concurrent provisions of one Goal agree on a single folder.
    fn reserve_plan_folder(
        &self,
        user_id: &str,
        goal_id: &str,
        key: &str,
        candidate: &str,
    ) -> Result<String, String> {
        let connection = self.lock_connection()?;
        connection
            .execute(
                "UPDATE goals SET plan_folder=?3 WHERE id=?1 AND user_id=?2 AND plan_folder IS NULL",
                params![goal_id, user_id, candidate],
            )
            .map_err(db_error)?;
        let folder: Option<String> = connection
            .query_row(
                "SELECT plan_folder FROM goals WHERE id=?1 AND user_id=?2",
                params![goal_id, user_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        folder
            .filter(|folder| parse_folder_name(folder).ok() == Some(key))
            .ok_or_else(|| PLANNING_UNAVAILABLE.to_string())
    }

    /// Recover an already provisioned planning directory for session resume.
    /// A missing directory means this is an ordinary chat, not a reason to
    /// create planning files implicitly.
    pub fn run_planning_directory(
        &self,
        user_id: &str,
        run_id: &str,
    ) -> Result<Option<RunPlanningArtifacts>, String> {
        let location = self.planning_location(user_id, run_id)?;
        let Some(folder) = location.plan_folder else {
            return Ok(None);
        };
        existing_planning(&location.worktree, &folder)
            .map(|directory| {
                directory.map(|path| RunPlanningArtifacts {
                    worktree_path: location.worktree.to_string_lossy().into_owned(),
                    directory: path.to_string_lossy().into_owned(),
                })
            })
            .map_err(|_| PLANNING_UNAVAILABLE.to_string())
    }

    /// Whether the active root Run for this conversation owns planning
    /// artifacts. Resume uses this to avoid silently restoring a Plan-mode
    /// chat without the native capability that carries its artifact path.
    pub fn conversation_has_run_planning(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<bool, String> {
        let run_id = self
            .lock_connection()?
            .query_row(
                "SELECT run.id
                 FROM runs AS run
                 WHERE run.user_id=?1 AND run.parent_conversation_id=?2
                   AND run.phase<>'settled'
                 ORDER BY run.created_at_ms DESC
                 LIMIT 1",
                params![user_id, conversation_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(db_error)?;
        match run_id {
            Some(run_id) => self
                .run_planning_directory(user_id, &run_id)
                .map(|artifacts| artifacts.is_some()),
            None => Ok(false),
        }
    }

    fn planning_location(&self, user_id: &str, run_id: &str) -> Result<PlanningLocation, String> {
        self.lock_connection()?
            .query_row(
                "SELECT thread.worktree_path,goal.id,goal.key,goal.title,goal.plan_folder
                 FROM runs AS run
                 JOIN goals AS goal ON goal.id=run.goal_id AND goal.user_id=run.user_id
                 JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
                  AND thread.repository_id=run.repository_id AND thread.kind='repository'
                  AND thread.state='active' AND thread.deleted_at IS NULL
                 JOIN repositories AS repository ON repository.id=run.repository_id
                  AND repository.user_id=run.user_id AND repository.deleted_at IS NULL
                 WHERE run.id=?1 AND run.user_id=?2 AND run.phase<>'settled'",
                params![run_id, user_id],
                |row| {
                    Ok(PlanningLocation {
                        worktree: PathBuf::from(row.get::<_, String>(0)?),
                        goal_id: row.get(1)?,
                        key: row.get(2)?,
                        title: row.get(3)?,
                        plan_folder: row.get(4)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)?
            .filter(|location| {
                // A recorded folder is used to build a path, so it must still
                // be a valid name for this Goal's key.
                location.plan_folder.as_deref().is_none_or(|folder| {
                    parse_folder_name(folder).ok() == Some(location.key.as_str())
                })
            })
            .ok_or_else(|| PLANNING_UNAVAILABLE.to_string())
    }
}
