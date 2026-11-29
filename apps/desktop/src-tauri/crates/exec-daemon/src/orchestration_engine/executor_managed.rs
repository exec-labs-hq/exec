//! Managed-session executor port and store-backed implementation (`O3.2`, `O4.6`, `OR.4`, `OR.5`, `OR.6`).

use std::sync::Arc;

use exec_domain::sessions::spec::{
    conversation_id_for_key, validate_opening_prompt_bytes, SpecError,
};
use exec_domain::store::Store;

use super::executor_select::ExecutorError;
pub use super::turn_completion::on_managed_turn_ended;

const INSERT_CONV_SQL: &str = "INSERT OR IGNORE INTO conversations(id, thread_id, user_id, title, created_at, updated_at, harness_id, selected_model_id, adapter_version, transcript_protocol, state, title_source) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, 'swarm-v1', 'canonical_ledger_v1', 'ready', 'generated')";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnEndOutcome {
    InterruptedIgnored,
    AlreadySettlingOrEnded,
    WaitingForAnswer,
    WaitingForChildren,
    RootIdle,
    Nudged,
    FallbackSettled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MidTurnCapability {
    Steer,
    Boundary,
    None,
}

pub fn mid_turn_capability(harness_id: &str) -> MidTurnCapability {
    match harness_id {
        "codex" | "pi" => MidTurnCapability::Steer,
        "claude_code" => MidTurnCapability::Boundary,
        _ => MidTurnCapability::None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InjectMessageRequest {
    pub conversation_id: String,
    pub text: String,
    pub expected_turn_id: Option<String>,
    pub interrupt: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InjectOutcome {
    Delivered,
    NoActiveTurn,
    TurnMismatch,
    Unsupported,
}

pub fn managed_request_key(worker_id: &str, generation: i64, candidate_position: i64) -> String {
    format!("swarm:{worker_id}:{generation}:{candidate_position}")
}

pub fn managed_conversation_id(request_key: &str) -> String {
    conversation_id_for_key(request_key)
}

pub fn validate_managed_opening(prompt: &str) -> Result<(), ExecutorError> {
    validate_opening_prompt_bytes(prompt, false).map_err(|err| match err {
        SpecError::TooLarge => ExecutorError::non_retryable("prompt_too_large", "Opening > 32 KiB"),
        SpecError::Invalid => ExecutorError::non_retryable("invalid_prompt", "Invalid prompt"),
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedLaunchRequest {
    pub user_id: String,
    pub thread_id: String,
    pub run_id: String,
    pub worker_id: String,
    pub generation: i64,
    pub candidate_position: i64,
    pub agent_id: String,
    pub model_id: Option<String>,
    pub effort: Option<String>,
    pub title: String,
    pub mutating: bool,
    pub sandbox_per_run: bool,
    pub worktree_override: Option<String>,
    pub request_key: String,
    pub conversation_id: String,
}

pub trait ManagedExecutor: Send + Sync {
    fn supports_sandbox(&self) -> bool {
        false
    }

    fn start_prepared_worker(
        &self,
        req: &ManagedLaunchRequest,
        secret: Option<&str>,
        prompt: &str,
        now_ms: i64,
    ) -> Result<(), ExecutorError> {
        self.bind_token(&req.conversation_id, secret);
        self.deliver_prompt(&req.conversation_id, prompt, now_ms)
    }

    /// Whether the Host can attach this conversation now. Advisory: it spares a
    /// bind that would be taken back, while `capacity_exhausted` stays the authority.
    fn has_session_room(&self, _user_id: &str, _conversation_id: &str) -> bool {
        true
    }

    fn create_session(
        &self,
        req: &ManagedLaunchRequest,
        now_ms: i64,
    ) -> Result<String, ExecutorError>;

    /// Start a turn with `prompt`, which Exec rendered, so the ledger records it as Exec's.
    fn deliver_prompt(
        &self,
        conversation_id: &str,
        prompt: &str,
        now_ms: i64,
    ) -> Result<(), ExecutorError>;

    fn inject_message(
        &self,
        req: &InjectMessageRequest,
        now_ms: i64,
    ) -> Result<InjectOutcome, ExecutorError> {
        let _ = (req, now_ms);
        Ok(InjectOutcome::Unsupported)
    }

    /// Close the session and confirm nothing of it is left running.
    ///
    /// This is not a read: a live turn is cut short by it. Callers that want the turn to end on
    /// its own first must ask `has_open_turn` before calling this.
    fn is_quiescent(&self, conversation_id: &str) -> Result<bool, ExecutorError>;

    /// Whether the conversation still has a turn that has not reached a terminal state. Reading it
    /// never touches the session. An executor that cannot tell answers `false`, which closes at once.
    fn has_open_turn(&self, _conversation_id: &str) -> Result<bool, ExecutorError> {
        Ok(false)
    }

    /// Confirm the turn ended without closing its scoped native attachment.
    /// An executor without that proof leaves the directive queued.
    fn is_turn_quiescent(&self, _conversation_id: &str) -> Result<bool, ExecutorError> {
        Ok(false)
    }

    fn bind_token(&self, _cid: &str, _secret: Option<&str>) {}

    fn stop_session(&self, cid: &str, interrupt_only: bool) -> Result<(), ExecutorError>;
}

pub struct StoreManagedExecutor {
    store: Arc<Store>,
}

impl StoreManagedExecutor {
    pub fn new(store: Arc<Store>) -> Arc<Self> {
        Arc::new(Self { store })
    }
}

impl ManagedExecutor for StoreManagedExecutor {
    fn create_session(
        &self,
        req: &ManagedLaunchRequest,
        now_ms: i64,
    ) -> Result<String, ExecutorError> {
        let guard = self
            .store
            .lock_connection()
            .map_err(|e| ExecutorError::pre_start("store_unavailable", e))?;
        if guard
            .query_row(
                "SELECT 1 FROM threads WHERE id=?1",
                (&req.thread_id,),
                |_| Ok(true),
            )
            .is_ok()
        {
            let params = (
                &req.conversation_id,
                &req.thread_id,
                &req.user_id,
                &req.title,
                now_ms,
                &req.agent_id,
                &req.model_id,
            );
            let _ = guard.execute(INSERT_CONV_SQL, params);
        }
        Ok(req.conversation_id.clone())
    }

    fn deliver_prompt(&self, _cid: &str, prompt: &str, _now_ms: i64) -> Result<(), ExecutorError> {
        validate_managed_opening(prompt)
    }

    fn inject_message(
        &self,
        req: &InjectMessageRequest,
        _now_ms: i64,
    ) -> Result<InjectOutcome, ExecutorError> {
        let guard = self
            .store
            .lock_connection()
            .map_err(|e| ExecutorError::pre_start("store_unavailable", e))?;
        let sql = "SELECT harness_id FROM conversations WHERE id = ?1";
        let h: Option<String> = guard
            .query_row(sql, (&req.conversation_id,), |r| r.get(0))
            .ok();
        match h.as_deref().map(mid_turn_capability) {
            Some(MidTurnCapability::Steer | MidTurnCapability::Boundary) => {
                Ok(InjectOutcome::NoActiveTurn)
            }
            _ => Ok(InjectOutcome::Unsupported),
        }
    }

    fn is_quiescent(&self, _conversation_id: &str) -> Result<bool, ExecutorError> {
        Ok(true)
    }

    fn stop_session(&self, _cid: &str, _interrupt_only: bool) -> Result<(), ExecutorError> {
        Ok(())
    }
}
