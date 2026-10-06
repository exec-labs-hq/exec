/// Durable placement assigned to a start that originated at a control node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkerTreePlacement {
    /// The durable direct parent that authenticated this delegated start.
    pub parent_worker_id: String,
    /// The durable authority class assigned to the new node.
    pub role: crate::store::orchestration::WorkerRole,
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
pub struct WorkerStartRequest {
    pub user_id: String,
    pub thread_id: String,
    pub parent_conversation_id: String,
    pub task: String,
    pub title: String,
    /// Where in the role's ordered candidate route to begin.
    pub from_position: i64,
    pub delegation_receipt_id: Option<String>,
    /// Present only for a file-control start. The Store verifies that this is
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
