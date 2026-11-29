//! Everything a session start does to the outside world, behind one trait, so
//! the state machine is tested with a fake and the daemon supplies the real one.

use super::spec::{AgentStartSpec, RunIsolationSpec};
use super::worker::CancelToken;
use crate::loops::failure::PauseCode;
use crate::store::mcp_capabilities::CapabilityGrant;

/// A failure already classified into the pause taxonomy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartFailure {
    pub code: PauseCode,
    pub detail: String,
}

impl StartFailure {
    pub fn new(code: PauseCode, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
}

/// The default branch resolved to one commit, so every replay starts from the same one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedBase {
    pub sha: String,
}

/// Where a work tree will live.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reservation {
    pub path: String,
    pub branch: String,
}

/// What was found at a reserved path after a crash.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorktreeCheck {
    /// It is the work tree this start made: use it.
    Adopt,
    /// Nothing is there: make it.
    Create,
    /// Something is there that cannot be proven to be this start's. Leave it.
    Preserve,
}

/// What the conversation shows about the first message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptState {
    /// The conversation has no activity: nothing was sent.
    NotSent,
    /// The first message is there.
    Delivered,
    /// There is activity Exec cannot account for.
    Uncertain,
}

/// A request to start one conversation.
#[derive(Debug, Clone)]
pub struct SpawnRequest {
    pub user_id: String,
    pub thread_id: String,
    pub conversation_id: String,
    pub worktree_path: String,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub effort: Option<String>,
    pub title: String,
    pub planning_request: Option<String>,
    pub plan_folder: Option<String>,
    pub isolation: Option<RunIsolationSpec>,
    /// What the session's capability is for. The conversation row must exist
    /// before a capability can, so issuing it is part of the spawn, between the
    /// conversation being recorded and the agent process starting.
    pub capability: CapabilityGrant,
}

pub trait SessionEffects: crate::auth_session::AuthSessionPort + Send + Sync {
    fn now_ms(&self) -> i64;
    /// The agent is installed and on, the Exec tools can attach, and the guide is published.
    fn requirements(&self, user_id: &str, spec: &AgentStartSpec) -> Result<(), StartFailure>;
    fn repository_path(&self, user_id: &str, repository_id: &str) -> Result<String, StartFailure>;
    fn resolve_base(
        &self,
        user_id: &str,
        repository_id: &str,
        cancel: &CancelToken,
    ) -> Result<ResolvedBase, StartFailure>;
    fn plan_worktree(
        &self,
        user_id: &str,
        repository_id: &str,
        thread_id: &str,
    ) -> Result<Reservation, StartFailure>;
    fn existing_workspace(
        &self,
        user_id: &str,
        repository_id: &str,
        thread_id: &str,
        loop_id: Option<&str>,
    ) -> Result<Reservation, StartFailure>;
    fn verify_worktree(
        &self,
        repository_path: &str,
        reservation: &Reservation,
        base_sha: &str,
    ) -> WorktreeCheck;
    fn create_worktree(
        &self,
        repository_path: &str,
        reservation: &Reservation,
        base_sha: &str,
        cancel: &CancelToken,
    ) -> Result<(), StartFailure>;
    fn scaffold(&self, worktree_path: &str) -> Result<(), StartFailure>;
    /// Idempotent: the same ids twice is one thread.
    fn record_thread(
        &self,
        user_id: &str,
        repository_id: &str,
        thread_id: &str,
        title: &str,
        reservation: &Reservation,
        loop_id: Option<&str>,
    ) -> Result<(), StartFailure>;
    fn conversation_exists(&self, user_id: &str, conversation_id: &str) -> bool;
    fn spawn_session(&self, request: &SpawnRequest) -> Result<(), StartFailure>;
    fn prompt_state(&self, user_id: &str, conversation_id: &str) -> PromptState;
    fn send_prompt(
        &self,
        user_id: &str,
        conversation_id: &str,
        text: &str,
        effort: Option<&str>,
        cancel: &CancelToken,
    ) -> Result<(), StartFailure>;
    /// Interrupt and close a conversation. Idempotent, and fine for one that never existed.
    fn close_conversation(&self, user_id: &str, conversation_id: &str) -> Result<(), StartFailure>;
}
