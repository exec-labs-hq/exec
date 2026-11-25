//! A Plan-mode chat's plan folder: reserved once, provisioned in the chat's
//! worktree, and recovered on resume. No Loop, Run, or Loop is involved.

use std::path::PathBuf;

use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};
use super::key::next_plan_number;
use crate::exec::plan::parse_folder_name;
use crate::exec::plan::provision::{
    create_exclusive, existing, new_folder_name, provision, validate_request,
};

const PLANNING_UNAVAILABLE: &str = "Planning artifacts are unavailable.";
/// Most folder claims tried when other chats take the chosen number first.
const MAX_CLAIM_ATTEMPTS: usize = 99;
const FALLBACK_TITLE: &str = "Plan";

/// Native-resolved scope of one Plan-mode chat.
///
/// Neither value originates in the renderer or agent process. Callers use the
/// worktree only to publish the managed skill before the agent starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanArtifacts {
    pub worktree_path: String,
    pub directory: String,
}

impl Store {
    /// Provision the plan folder of one chat, once.
    ///
    /// The request is accepted only as document content. SQLite chooses the
    /// worktree, so a renderer or agent can never redirect a plan to another
    /// checkout. Calling it again for the same conversation completes the
    /// folder it already recorded and never creates a second one.
    pub fn provision_plan_for_chat(
        &self,
        user_id: &str,
        thread_id: &str,
        conversation_id: &str,
        request: &str,
    ) -> Result<PlanArtifacts, String> {
        validate_request(request).map_err(|_| PLANNING_UNAVAILABLE.to_string())?;
        let (worktree, repository_id) = self.plan_thread(user_id, thread_id)?;
        let title = crate::loops::title_from_objective(request)
            .unwrap_or_else(|| FALLBACK_TITLE.to_string());
        if let Some(folder) = self.recorded_plan_folder(user_id, conversation_id)? {
            return finish(&worktree, &folder, &title, request);
        }
        for _ in 0..MAX_CLAIM_ATTEMPTS {
            let number = next_plan_number(&*self.lock_connection()?, &repository_id)?;
            let folder = new_folder_name(&worktree, &format!("EXE-{number}"), &title)
                .map_err(|_| PLANNING_UNAVAILABLE.to_string())?;
            if !create_exclusive(&worktree, &folder)
                .map_err(|_| PLANNING_UNAVAILABLE.to_string())?
            {
                continue;
            }
            let artifacts = finish(&worktree, &folder, &title, request)?;
            self.lock_connection()?
                .execute(
                    "INSERT INTO plan_sessions(
                       conversation_id,user_id,repository_id,plan_folder,thread_id,created_at_ms
                     ) VALUES(?1,?2,?3,?4,?5,?6)
                     ON CONFLICT(conversation_id) DO NOTHING",
                    params![
                        conversation_id,
                        user_id,
                        repository_id,
                        folder,
                        thread_id,
                        chrono::Utc::now().timestamp_millis()
                    ],
                )
                .map_err(db_error)?;
            return Ok(artifacts);
        }
        Err(PLANNING_UNAVAILABLE.to_string())
    }

    /// The conversation remains a plan chat even if its files have been moved or deleted.
    pub(crate) fn has_plan_session(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<bool, String> {
        self.lock_connection()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM plan_sessions WHERE user_id=?1 AND conversation_id=?2)",
                params![user_id, conversation_id],
                |row| row.get(0),
            )
            .map_err(db_error)
    }

    /// The plan folder a conversation wrote, for session resume. No row means an
    /// ordinary chat, which gets no planning environment.
    pub fn plan_session_artifacts(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<PlanArtifacts>, String> {
        let row: Option<(String, String)> = self
            .lock_connection()?
            .query_row(
                "SELECT thread.worktree_path, session.plan_folder
                 FROM plan_sessions AS session
                 JOIN threads AS thread ON thread.id = session.thread_id
                  AND thread.user_id = session.user_id AND thread.kind = 'repository'
                  AND thread.state = 'active' AND thread.deleted_at IS NULL
                 WHERE session.conversation_id = ?1 AND session.user_id = ?2",
                params![conversation_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((worktree, folder)) = row else {
            return Ok(None);
        };
        let worktree = PathBuf::from(worktree);
        existing(&worktree, &folder)
            .map(|directory| {
                directory.map(|path| PlanArtifacts {
                    worktree_path: worktree.to_string_lossy().into_owned(),
                    directory: path.to_string_lossy().into_owned(),
                })
            })
            .map_err(|_| PLANNING_UNAVAILABLE.to_string())
    }

    /// Recover the plan folder of a continuing or resumed Loop Run so `EXEC_PLANNING_DIR` stays bound.
    pub fn loop_run_plan_artifacts(
        &self,
        user_id: &str,
        thread_id: &str,
        run_id: &str,
    ) -> Result<Option<PlanArtifacts>, String> {
        let Some(status) = self.loop_status(user_id, run_id)? else {
            return Ok(None);
        };
        let Some(plan) = status.plan else {
            return Ok(None);
        };
        let (worktree, _) = self.plan_thread(user_id, thread_id)?;
        existing(&worktree, &plan.folder)
            .map(|directory| {
                directory.map(|path| PlanArtifacts {
                    worktree_path: worktree.to_string_lossy().into_owned(),
                    directory: path.to_string_lossy().into_owned(),
                })
            })
            .map_err(|_| PLANNING_UNAVAILABLE.to_string())
    }

    fn recorded_plan_folder(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<String>, String> {
        let folder: Option<String> = self
            .lock_connection()?
            .query_row(
                "SELECT plan_folder FROM plan_sessions WHERE conversation_id = ?1 AND user_id = ?2",
                params![conversation_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        // A recorded folder builds a path, so it must still be a valid name.
        Ok(folder.filter(|folder| parse_folder_name(folder).is_ok()))
    }

    fn plan_thread(&self, user_id: &str, thread_id: &str) -> Result<(PathBuf, String), String> {
        self.lock_connection()?
            .query_row(
                "SELECT thread.worktree_path, thread.repository_id
                 FROM threads AS thread
                 JOIN repositories AS repository ON repository.id = thread.repository_id
                  AND repository.user_id = thread.user_id AND repository.deleted_at IS NULL
                 WHERE thread.id = ?1 AND thread.user_id = ?2 AND thread.kind = 'repository'
                   AND thread.state = 'active' AND thread.deleted_at IS NULL
                   AND thread.worktree_path IS NOT NULL",
                params![thread_id, user_id],
                |row| Ok((PathBuf::from(row.get::<_, String>(0)?), row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?
            .ok_or_else(|| PLANNING_UNAVAILABLE.to_string())
    }
}

fn finish(
    worktree: &std::path::Path,
    folder: &str,
    title: &str,
    request: &str,
) -> Result<PlanArtifacts, String> {
    provision(worktree, folder, title, request)
        .map(|directory| PlanArtifacts {
            worktree_path: worktree.to_string_lossy().into_owned(),
            directory: directory.to_string_lossy().into_owned(),
        })
        .map_err(|_| PLANNING_UNAVAILABLE.to_string())
}
