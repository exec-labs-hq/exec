use super::wire_enum::wire_enum;

wire_enum! {
    /// Where a worker's files live relative to its parent's.
    pub enum SwarmIsolation {
        /// The parent's worktree, one writer at a time under the write lease.
        Shared = "shared",
        /// A temporary child worktree of its own, so competing writers never collide.
        Worktree = "worktree",
    }
}

wire_enum! {
    /// Which orchestration tools one session may see and call.
    ///
    /// Decided once when the session is admitted. `Readback` is what a finished
    /// worker keeps for a few minutes: it may only repeat its own result.
    pub enum OrchestrationAccess {
        None = "none",
        Member = "member",
        Delegate = "delegate",
        Readback = "readback",
    }
}

/// The persisted authorization class for a node in an orchestration tree.
///
/// This is intentionally unrelated to a cloud role's display name.  A daemon
/// records the class at admission and later authorizes from this durable fact.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerRole {
    Orchestrator,
    Worker,
}

impl WorkerRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Orchestrator => "orchestrator",
            Self::Worker => "worker",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "orchestrator" => Some(Self::Orchestrator),
            "worker" => Some(Self::Worker),
            _ => None,
        }
    }
}

/// Durable placement assigned to a start that originated at a control node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkerTreePlacement {
    /// The durable direct parent that authenticated this delegated start.
    pub parent_worker_id: String,
    /// The durable authority class assigned to the new node.
    pub role: WorkerRole,
}

/// Everything about *what* to start, separated from the service handles that
/// say *how*.
///
/// These fields are almost all strings, and several are interchangeable at the
/// type level (`thread_id`, `parent_conversation_id`, `task`, `title`). As
/// positional arguments, transposing two of them compiles cleanly and fails at
/// runtime in a way no test is guaranteed to catch. Naming them at the call
/// site removes that whole class of defect.
#[derive(Debug, Clone)]
pub struct TerminalWorkerStart {
    pub user_id: String,
    pub thread_id: String,
    pub parent_conversation_id: String,
    pub task: String,
    pub title: String,
    /// Where in the role's ordered candidate route to begin.
    pub from_position: i64,
    pub delegation_receipt_id: Option<String>,
    /// Present only for a control-node start. The Store verifies that this is
    /// an orchestrator in the same Run before creating the child row.
    pub tree_placement: Option<WorkerTreePlacement>,
}

/// The outcome the renderer needs to open the right background tab.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedWorker {
    pub worker_id: String,
    pub run_id: String,
    pub thread_id: String,
    /// A managed worker's own chat tab, opened in the background by the renderer.
    /// None for a terminal worker, which is watched in a terminal tab instead.
    pub conversation_id: Option<String>,
    /// A terminal worker's owned PTY, which its tab attaches to. None for a
    /// managed worker.
    pub pty_id: Option<String>,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub model_effort: Option<String>,
    pub title: String,
    pub role_name: String,
}
