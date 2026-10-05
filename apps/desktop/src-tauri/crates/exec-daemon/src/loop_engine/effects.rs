//! Everything a session start does to the machine, over the real Store, Git,
//! and Harness Host.
//!
//! The state machine in `exec_domain::sessions` decides the order and survives
//! crashes. This file only performs one effect at a time, and each one is safe
//! to repeat.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::harness_host::runtime::{
    close_conversation_for_archive, create_thread_conversation_with_capability,
    send_conversation_text, HarnessHostRuntime,
};
use exec_domain::loops::failure::PauseCode;
use exec_domain::paths::{allocate_worktree_path, VisibleRoots};
use exec_domain::reliability::ServiceError;
use exec_domain::sessions::effects::{
    PromptState, Reservation, ResolvedBase, SessionEffects, SpawnRequest, StartFailure,
    WorktreeCheck,
};
use exec_domain::sessions::requirements::supports_exec_mcp;
use exec_domain::sessions::spec::AgentStartSpec;
use exec_domain::sessions::worker::CancelToken;
use exec_domain::store::{Store, Thread, ThreadKind};
use exec_domain::tasks::TaskService;
use exec_domain::{Clock, SystemClock};

use super::workspace;

/// How long Exec waits for the coding agent to take its first message.
const PROMPT_WAIT: Duration = Duration::from_secs(60);

pub(crate) struct DaemonSessionEffects {
    pub(crate) store: Arc<Store>,
    pub(crate) harness: Arc<HarnessHostRuntime>,
    pub(crate) tasks: Arc<TaskService>,
    pub(crate) runtime: tokio::runtime::Handle,
    pub(crate) roots: VisibleRoots,
    pub(crate) clock: Arc<SystemClock>,
}

fn internal(error: impl std::fmt::Display) -> StartFailure {
    StartFailure::new(PauseCode::InternalError, error.to_string())
}

/// A Harness Host refusal, in the words of the pause taxonomy.
fn host_failure(error: ServiceError, fallback: PauseCode) -> StartFailure {
    let code = match error.code.as_str() {
        "harness_unavailable" | "unsupported_capability" => PauseCode::AgentUnavailable,
        _ => fallback,
    };
    StartFailure::new(code, format!("{}: {}", error.code, error.message))
}

impl DaemonSessionEffects {
    fn repository(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<exec_domain::store::Repository, StartFailure> {
        self.store
            .repository(user_id, repository_id)
            .map_err(internal)?
            .ok_or_else(|| {
                StartFailure::new(PauseCode::RepositoryUnavailable, "the project was removed")
            })
    }
}

impl SessionEffects for DaemonSessionEffects {
    fn now_ms(&self) -> i64 {
        self.clock.now_millis()
    }

    fn requirements(&self, user_id: &str, spec: &AgentStartSpec) -> Result<(), StartFailure> {
        let enabled = self.store.enabled_harness_ids(user_id).map_err(internal)?;
        if !enabled.contains(&spec.harness_id) || !supports_exec_mcp(&spec.harness_id) {
            return Err(StartFailure::new(
                PauseCode::AgentUnavailable,
                format!("{} cannot run a Loop here", spec.harness_id),
            ));
        }
        let installed = self.store.skill_installations().map_err(internal)?;
        for skill in spec
            .requires
            .iter()
            .filter_map(|need| need.strip_prefix("skill:"))
        {
            let present = installed
                .iter()
                .any(|entry| entry.skill_name == skill && entry.state == "installed");
            if !present {
                return Err(StartFailure::new(
                    PauseCode::SkillUnavailable,
                    format!("the {skill} skill is not installed"),
                ));
            }
        }
        Ok(())
    }

    fn repository_path(&self, user_id: &str, repository_id: &str) -> Result<String, StartFailure> {
        Ok(self.repository(user_id, repository_id)?.path)
    }

    fn resolve_base(
        &self,
        user_id: &str,
        repository_id: &str,
        cancel: &CancelToken,
    ) -> Result<ResolvedBase, StartFailure> {
        let repository = self.repository(user_id, repository_id)?;
        workspace::resolve_base(Path::new(&repository.path), &repository.base_branch, cancel)
    }

    fn plan_worktree(
        &self,
        user_id: &str,
        repository_id: &str,
        thread_id: &str,
    ) -> Result<Reservation, StartFailure> {
        let repository = self.repository(user_id, repository_id)?;
        let path = allocate_worktree_path(&self.roots, &repository.name, &repository.id, thread_id);
        Ok(Reservation {
            path: path.to_string_lossy().into_owned(),
            branch: thread_id.to_string(),
        })
    }

    fn existing_workspace(
        &self,
        user_id: &str,
        _repository_id: &str,
        thread_id: &str,
        loop_id: Option<&str>,
    ) -> Result<Reservation, StartFailure> {
        let gone =
            |detail: &str| StartFailure::new(PauseCode::WorkspaceRemoved, detail.to_string());
        let loop_id = loop_id.ok_or_else(|| gone("the start names no Loop"))?;
        let thread = self
            .store
            .loop_workspace(user_id, thread_id, loop_id)
            .map_err(internal)?
            .ok_or_else(|| gone("the work tree was archived or removed"))?;
        if !Path::new(&thread.worktree_path).is_dir() {
            return Err(gone("the work tree folder is gone"));
        }
        Ok(Reservation {
            path: thread.worktree_path,
            branch: thread.branch,
        })
    }

    fn verify_worktree(
        &self,
        repository_path: &str,
        reservation: &Reservation,
        base_sha: &str,
    ) -> WorktreeCheck {
        workspace::verify_worktree(
            Path::new(repository_path),
            reservation,
            base_sha,
            &CancelToken::default(),
        )
    }

    fn create_worktree(
        &self,
        repository_path: &str,
        reservation: &Reservation,
        base_sha: &str,
        cancel: &CancelToken,
    ) -> Result<(), StartFailure> {
        workspace::create_worktree(Path::new(repository_path), reservation, base_sha, cancel)
    }

    fn scaffold(&self, worktree_path: &str) -> Result<(), StartFailure> {
        exec_domain::exec::scaffold_repository(Path::new(worktree_path))
            .map(|_| ())
            .map_err(|error| StartFailure::new(PauseCode::WorkspaceUnavailable, error.message))
    }

    fn record_thread(
        &self,
        user_id: &str,
        repository_id: &str,
        thread_id: &str,
        title: &str,
        reservation: &Reservation,
        loop_id: Option<&str>,
    ) -> Result<(), StartFailure> {
        let loop_id = loop_id.ok_or_else(|| internal("the start names no Loop"))?;
        let now = self.clock.now_millis() / 1000;
        let thread = Thread {
            id: thread_id.to_string(),
            repository_id: Some(repository_id.to_string()),
            kind: ThreadKind::Repository,
            title: title.to_string(),
            branch: reservation.branch.clone(),
            worktree_path: reservation.path.clone(),
            last_active: now,
            pinned: false,
            created_at: now,
            updated_at: now,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        self.store
            .record_loop_workspace(user_id, &thread, loop_id)
            .map_err(internal)
    }

    fn conversation_exists(&self, user_id: &str, conversation_id: &str) -> bool {
        matches!(
            self.store.conversation_binding(user_id, conversation_id),
            Ok(Some(_))
        )
    }

    fn spawn_session(&self, request: &SpawnRequest) -> Result<(), StartFailure> {
        self.runtime
            .block_on(create_thread_conversation_with_capability(
                self.harness.clone(),
                self.tasks.clone(),
                request.user_id.clone(),
                request.thread_id.clone(),
                request.harness_id.clone(),
                request.model_id.clone(),
                request.title.clone(),
                request.conversation_id.clone(),
                None,
                request.planning_request.clone(),
                Some(request.capability.clone()),
            ))
            .map(|_| ())
            .map_err(|error| host_failure(error, PauseCode::AgentSpawnFailed))
    }

    fn prompt_state(&self, user_id: &str, conversation_id: &str) -> PromptState {
        match self.store.conversation_turns(user_id, conversation_id) {
            Ok(turns) if turns.is_empty() => PromptState::NotSent,
            Ok(turns) if turns.len() == 1 => PromptState::Delivered,
            // Anything else, or a ledger that cannot be read, is not Exec's to guess about.
            _ => PromptState::Uncertain,
        }
    }

    fn send_prompt(
        &self,
        user_id: &str,
        conversation_id: &str,
        text: &str,
        effort: Option<&str>,
        _cancel: &CancelToken,
    ) -> Result<(), StartFailure> {
        let send = send_conversation_text(
            self.harness.clone(),
            self.tasks.clone(),
            user_id.to_string(),
            conversation_id.to_string(),
            text.to_string(),
            effort.map(str::to_string),
        );
        match self
            .runtime
            .block_on(async { tokio::time::timeout(PROMPT_WAIT, send).await })
        {
            Ok(Ok(())) => Ok(()),
            Ok(Err(error)) => Err(host_failure(error, PauseCode::PromptUncertain)),
            // The agent may have taken it: only the ledger can say, on the next look.
            Err(_) => Err(StartFailure::new(
                PauseCode::PromptUncertain,
                "the agent did not confirm the first message in time",
            )),
        }
    }

    fn close_conversation(&self, user_id: &str, conversation_id: &str) -> Result<(), StartFailure> {
        if !self.conversation_exists(user_id, conversation_id) {
            return Ok(());
        }
        self.runtime
            .block_on(close_conversation_for_archive(
                self.harness.clone(),
                user_id.to_string(),
                conversation_id.to_string(),
            ))
            .map(|_| ())
            .map_err(|error| host_failure(error, PauseCode::CloseFailed))
    }
}
