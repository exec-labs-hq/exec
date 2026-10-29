//! The session worker: walks one start request to `prompted`, or to `failed`.
//!
//! Every state that names an effect is committed before the effect begins, and
//! every commit names the worker's epoch and carries the cancellation guard, so
//! once a stop is recorded no new effect begins and a lost lease moves nothing.
//! Each step is safe to run twice, so a crash is repaired by claiming the row.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::effects::{PromptState, SessionEffects, SpawnRequest, StartFailure};
use super::spec::{AgentStartSpec, FrozenSpec, Workspace};
use crate::loops::failure::PauseCode;
use crate::orchestration::types::OrchestrationAccess;
use crate::store::mcp_capabilities::CapabilityGrant;
use crate::store::sessions::{StartPatch, StartRequest, StartState};
use crate::store::Store;

/// Seen by long effects so a stop interrupts them instead of waiting them out.
#[derive(Debug, Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// How a pass over one request ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartOutcome {
    Prompted,
    Failed(String),
    /// The lease was lost or a stop was recorded. Nothing more was done.
    Fenced,
}

enum Stop {
    Fenced,
    Failed(StartFailure),
}

impl From<StartFailure> for Stop {
    fn from(failure: StartFailure) -> Self {
        Self::Failed(failure)
    }
}

/// The value of a `name:value` tag.
pub fn tag_value(tags_json: &str, name: &str) -> Option<String> {
    let tags: Vec<String> = serde_json::from_str(tags_json).ok()?;
    tags.iter()
        .find_map(|tag| tag.strip_prefix(&format!("{name}:")).map(str::to_string))
}

mod workspace;

struct Pass<'a> {
    store: &'a Store,
    effects: &'a dyn SessionEffects,
    request: StartRequest,
    spec: AgentStartSpec,
    epoch: i64,
    cancel: &'a CancelToken,
    account: Option<crate::auth_session::AccountLease>,
}

/// Walk one claimed request as far as it will go.
pub fn run_start(
    store: &Store,
    effects: &dyn SessionEffects,
    request: StartRequest,
    epoch: i64,
    cancel: &CancelToken,
) -> StartOutcome {
    let Ok(spec) = FrozenSpec::parse(&request.spec_json) else {
        let _ = store.fail_start(
            &request.idempotency_key,
            epoch,
            "internal_error",
            Some("the saved start is unreadable"),
            effects.now_ms(),
        );
        return StartOutcome::Failed("internal_error".into());
    };
    let mut pass = Pass {
        store,
        effects,
        request,
        spec,
        epoch,
        cancel,
        account: None,
    };
    loop {
        match pass.step() {
            Ok(StartState::Prompted) => return StartOutcome::Prompted,
            Ok(_) => {}
            Err(Stop::Fenced) => return StartOutcome::Fenced,
            Err(Stop::Failed(failure)) => {
                let code = failure.code.as_str();
                let detail = failure.detail.chars().take(2048).collect::<String>();
                return match store.fail_start(
                    &pass.request.idempotency_key,
                    epoch,
                    code,
                    Some(&detail),
                    effects.now_ms(),
                ) {
                    Ok(true) => StartOutcome::Failed(code.to_string()),
                    _ => StartOutcome::Fenced,
                };
            }
        }
    }
}

impl Pass<'_> {
    fn authorize(&mut self) -> Result<(), Stop> {
        let account = self.effects.require(self.user()).map_err(|_| {
            StartFailure::new(PauseCode::ProviderAuth, "Sign in to continue this Loop.")
        })?;
        if self.account.as_ref().is_some_and(|old| old != &account) {
            return Err(StartFailure::new(
                PauseCode::ProviderAuth,
                "The signed-in account changed while this Loop was starting.",
            )
            .into());
        }
        self.account = Some(account);
        Ok(())
    }

    fn step(&mut self) -> Result<StartState, Stop> {
        if self.cancel.is_cancelled() {
            return Err(Stop::Fenced);
        }
        if self.effects.now_ms() > self.request.deadline_at_ms {
            return Err(StartFailure::new(
                PauseCode::TimeLimit,
                "the pursuit's time ran out while it was starting",
            )
            .into());
        }
        self.authorize()?;
        match self.request.state {
            StartState::Accepted => self.reserve_workspace(),
            StartState::WorkspaceReserved => self.make_workspace(),
            StartState::WorkspaceReady => {
                self.advance(StartState::SessionSpawning, &StartPatch::default())
            }
            StartState::SessionSpawning => self.spawn(),
            StartState::SessionCreated => {
                self.advance(StartState::PromptSending, &StartPatch::default())
            }
            StartState::PromptSending => self.prompt(),
            StartState::Prompted | StartState::Failed => Ok(self.request.state),
        }
    }

    fn advance(&mut self, to: StartState, patch: &StartPatch<'_>) -> Result<StartState, Stop> {
        let moved = self
            .store
            .advance_start(
                &self.request.idempotency_key,
                self.epoch,
                to,
                patch,
                self.effects.now_ms(),
            )
            .map_err(|error| StartFailure::new(PauseCode::InternalError, error))?;
        if !moved {
            return Err(Stop::Fenced);
        }
        self.request.state = to;
        if let Some(path) = patch.worktree_path {
            self.request.worktree_path = Some(path.to_string());
        }
        if let Some(branch) = patch.branch_name {
            self.request.branch_name = Some(branch.to_string());
        }
        if let Some(sha) = patch.base_sha {
            self.request.base_sha = Some(sha.to_string());
        }
        Ok(to)
    }

    fn user(&self) -> &str {
        &self.request.user_id
    }

    fn spawn(&mut self) -> Result<StartState, Stop> {
        let user = self.request.user_id.clone();
        if !self
            .effects
            .conversation_exists(&user, &self.request.conversation_id)
        {
            let worktree = self.request.worktree_path.clone().unwrap_or_default();
            self.authorize()?;
            self.effects.spawn_session(&SpawnRequest {
                user_id: user,
                thread_id: self.request.thread_id.clone(),
                conversation_id: self.request.conversation_id.clone(),
                worktree_path: worktree,
                harness_id: self.spec.harness_id.clone(),
                model_id: self.spec.model_id.clone(),
                effort: self.spec.effort.clone(),
                title: match &self.spec.workspace {
                    Workspace::New { title } | Workspace::Worker { title, .. } => title.clone(),
                    Workspace::Existing { .. } => "Loop".to_string(),
                },
                planning_request: self.spec.planning_request.clone(),
                plan_folder: tag_value(&self.request.tags, "plan"),
                capability: CapabilityGrant {
                    run_id: tag_value(&self.request.tags, "run"),
                    orchestration: match tag_value(&self.request.tags, "orchestration").as_deref() {
                        Some("member") => OrchestrationAccess::Member,
                        Some("delegate") => OrchestrationAccess::Delegate,
                        _ if tag_value(&self.request.tags, "run").is_some() => {
                            OrchestrationAccess::Delegate
                        }
                        _ => OrchestrationAccess::None,
                    },
                    deadline_at_ms: self.request.deadline_at_ms,
                },
            })?;
        }
        if let (Some(worker_id), Some(generation)) = (
            tag_value(&self.request.tags, "worker"),
            tag_value(&self.request.tags, "generation").and_then(|g| g.parse::<i64>().ok()),
        ) {
            self.store
                .bind_worker_attempt(
                    &worker_id,
                    generation,
                    Some(&self.request.conversation_id),
                    None,
                    self.effects.now_ms(),
                )
                .map_err(|error| StartFailure::new(PauseCode::InternalError, error))?;
        }
        self.advance(StartState::SessionCreated, &StartPatch::default())
    }

    fn prompt(&mut self) -> Result<StartState, Stop> {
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
