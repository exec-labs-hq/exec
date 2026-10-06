use serde::Serialize;

/// Where a start is. Each state that names an effect is committed before the
/// effect begins, so a crash always finds what may already have happened.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StartState {
    Accepted,
    WorkspaceReserved,
    WorkspaceReady,
    SessionSpawning,
    SessionCreated,
    PromptSending,
    Prompted,
    Failed,
}

impl StartState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Accepted => "accepted",
            Self::WorkspaceReserved => "workspace_reserved",
            Self::WorkspaceReady => "workspace_ready",
            Self::SessionSpawning => "session_spawning",
            Self::SessionCreated => "session_created",
            Self::PromptSending => "prompt_sending",
            Self::Prompted => "prompted",
            Self::Failed => "failed",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        [
            Self::Accepted,
            Self::WorkspaceReserved,
            Self::WorkspaceReady,
            Self::SessionSpawning,
            Self::SessionCreated,
            Self::PromptSending,
            Self::Prompted,
            Self::Failed,
        ]
        .into_iter()
        .find(|state| state.as_str() == value)
    }

    /// Nothing more will begin for a start in a terminal state.
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Prompted | Self::Failed)
    }
}

/// One row of `agent_start_requests`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartRequest {
    pub idempotency_key: String,
    pub user_id: String,
    pub repository_id: String,
    pub spec_json: String,
    pub spec_sha256: String,
    pub thread_id: String,
    pub conversation_id: String,
    pub worktree_path: Option<String>,
    pub branch_name: Option<String>,
    pub base_sha: Option<String>,
    pub state: StartState,
    pub reason_code: Option<String>,
    pub reason_detail: Option<String>,
    pub lease_epoch: i64,
    pub lease_expires_at_ms: Option<i64>,
    pub deadline_at_ms: i64,
    pub stop_requested_at_ms: Option<i64>,
    pub closed_at_ms: Option<i64>,
    pub tags: String,
}

/// What a caller submits.
#[derive(Debug, Clone)]
pub struct NewStart<'a> {
    pub idempotency_key: &'a str,
    pub user_id: &'a str,
    pub spec_json: &'a str,
    pub spec_sha256: &'a str,
    pub deadline_at_ms: i64,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcceptOutcome {
    /// A new row: the worker will pick it up.
    Created(StartRequest),
    /// The same key and the same specification: the current row.
    Replay(StartRequest),
    /// The same key with a different specification. Nothing changed.
    Conflict,
    /// Too many open starts for this person. No row was written.
    Busy,
}

/// What a transition may record besides the new state.
#[derive(Debug, Clone, Default)]
pub struct StartPatch<'a> {
    pub worktree_path: Option<&'a str>,
    pub branch_name: Option<&'a str>,
    pub base_sha: Option<&'a str>,
}

/// What a stop names: a session that exists, or a start that may not have made one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopTarget<'a> {
    Conversation(&'a str),
    Request(&'a str),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StopOutcome {
    pub key: String,
    /// `closed` when nothing was ever created, `stopping` when a worker must finish.
    pub closed: bool,
    pub request_state: StartState,
}
