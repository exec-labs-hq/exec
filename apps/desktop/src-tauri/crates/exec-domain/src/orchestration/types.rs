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
    /// The plan task this worker executes, when the start came from a plan.
    pub exec_task_id: Option<String>,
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
    /// The Goal key a parent should announce once after its first delegation.
    /// Retries and idempotent replays are always `None`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tracking_key: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::StartedWorker;

    fn started(tracking_key: Option<&str>) -> StartedWorker {
        StartedWorker {
            worker_id: "worker-1".to_string(),
            run_id: "run-1".to_string(),
            thread_id: "thread-1".to_string(),
            conversation_id: None,
            pty_id: None,
            harness_id: "codex".to_string(),
            model_id: None,
            model_effort: None,
            title: "Inspect auth".to_string(),
            role_name: "Investigator".to_string(),
            tracking_key: tracking_key.map(str::to_string),
        }
    }

    #[test]
    fn tracking_key_is_serialized_only_when_a_goal_was_created() {
        let created = serde_json::to_value(started(Some("EXE-1"))).unwrap();
        let existing = serde_json::to_value(started(None)).unwrap();

        assert_eq!(created["trackingKey"], "EXE-1");
        assert!(existing.get("trackingKey").is_none());
    }
}
