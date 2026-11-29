//! The workspace half of a start: reserve it, make it, record its thread.

use super::{tag_value, Pass, Stop};
use crate::loops::failure::PauseCode;
use crate::sessions::effects::{PromptState, Reservation, StartFailure, WorktreeCheck};
use crate::sessions::spec::Workspace;
use crate::store::sessions::{StartPatch, StartState};

impl Pass<'_> {
    pub(super) fn reserve_workspace(&mut self) -> Result<StartState, Stop> {
        self.effects.requirements(self.user(), &self.spec)?;
        match &self.spec.workspace {
            Workspace::Existing { thread_id } => {
                let loop_id = tag_value(&self.request.tags, "loop");
                let reservation = self.effects.existing_workspace(
                    self.user(),
                    &self.request.repository_id,
                    thread_id,
                    loop_id.as_deref(),
                )?;
                self.advance(
                    StartState::WorkspaceReady,
                    &StartPatch {
                        worktree_path: Some(&reservation.path),
                        branch_name: Some(&reservation.branch),
                        base_sha: None,
                    },
                )
            }
            Workspace::Worker {
                thread_id,
                worktree_override,
                ..
            } => {
                let branch = thread_id.clone();
                let path = match worktree_override.as_deref() {
                    Some(override_path) => override_path.to_string(),
                    None => {
                        self.effects
                            .existing_workspace(
                                self.user(),
                                &self.request.repository_id,
                                &branch,
                                None,
                            )?
                            .path
                    }
                };
                self.advance(
                    StartState::WorkspaceReady,
                    &StartPatch {
                        worktree_path: Some(&path),
                        branch_name: Some(&branch),
                        base_sha: None,
                    },
                )
            }
            Workspace::New { .. } => {
                let base = self.effects.resolve_base(
                    self.user(),
                    &self.request.repository_id,
                    self.cancel,
                )?;
                self.authorize()?;
                let reservation = self.effects.plan_worktree(
                    self.user(),
                    &self.request.repository_id,
                    &self.request.thread_id,
                )?;
                // Recorded before any Git side effect: a crash finds what was meant.
                self.advance(
                    StartState::WorkspaceReserved,
                    &StartPatch {
                        worktree_path: Some(&reservation.path),
                        branch_name: Some(&reservation.branch),
                        base_sha: Some(&base.sha),
                    },
                )
            }
        }
    }

    pub(super) fn make_workspace(&mut self) -> Result<StartState, Stop> {
        let (Some(path), Some(branch), Some(base_sha)) = (
            self.request.worktree_path.clone(),
            self.request.branch_name.clone(),
            self.request.base_sha.clone(),
        ) else {
            return Err(StartFailure::new(
                PauseCode::InternalError,
                "the reserved work tree was not recorded",
            )
            .into());
        };
        let reservation = Reservation { path, branch };
        let repo = self
            .effects
            .repository_path(self.user(), &self.request.repository_id)?;
        self.authorize()?;
        match self.effects.verify_worktree(&repo, &reservation, &base_sha) {
            WorktreeCheck::Adopt => {}
            WorktreeCheck::Create => {
                self.authorize()?;
                self.effects
                    .create_worktree(&repo, &reservation, &base_sha, self.cancel)?
            }
            WorktreeCheck::Preserve => {
                return Err(StartFailure::new(
                    PauseCode::WorkspaceNeedsReview,
                    "a half-made work tree was found",
                )
                .into());
            }
        }
        self.authorize()?;
        self.effects.scaffold(&reservation.path)?;
        self.authorize()?;
        let Workspace::New { title } = &self.spec.workspace else {
            return Err(StartFailure::new(
                PauseCode::InternalError,
                "a reserved start has no new work tree",
            )
            .into());
        };
        self.effects.record_thread(
            self.user(),
            &self.request.repository_id,
            &self.request.thread_id,
            title,
            &reservation,
            tag_value(&self.request.tags, "loop").as_deref(),
        )?;
        self.advance(StartState::WorkspaceReady, &StartPatch::default())
    }

    pub(super) fn prompt(&mut self) -> Result<StartState, Stop> {
        let user = self.request.user_id.clone();
        match self
            .effects
            .prompt_state(&user, &self.request.conversation_id)
        {
            PromptState::Delivered => {}
            PromptState::Uncertain => {
                return Err(StartFailure::new(
                    PauseCode::PromptUncertain,
                    "the conversation already has activity Exec did not start",
                )
                .into());
            }
            PromptState::NotSent => {
                self.authorize()?;
                self.effects.send_prompt(
                    &user,
                    &self.request.conversation_id,
                    &self.spec.prompt,
                    self.spec.effort.as_deref(),
                    self.cancel,
                )?;
            }
        }
        self.advance(StartState::Prompted, &StartPatch::default())
    }
}
