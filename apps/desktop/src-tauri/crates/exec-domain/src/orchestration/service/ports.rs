//! What the service asks of the machine it runs on.
//!
//! The ledger cannot stop a process or move a file. These two ports are where
//! the daemon does, so the service stays the one place that decides and the
//! same decisions run wherever the ledger lives.

use crate::orchestration::refusal::ServiceRefusal;

/// The processes behind agents.
pub trait AgentRuntime: Send + Sync {
    /// Start tearing down every accepted stop, and return at once.
    fn sweep_stops(&self);
    /// Tear down every accepted stop, and return when each target has ended or its grace is up.
    fn settle_stops(&self);
    /// Let the Console know a new message was recorded in `run_id`.
    fn notify_message(&self, _run_id: &str) {}
    /// Let the Console know a worker of `run_id` started, so it can redraw the swarm.
    fn notify_changed(&self, _run_id: &str) {}
    /// Wake the orchestration engine to launch admitted workers or deliver queued messages.
    fn wake_engine(&self) {}
    /// Synchronously settle any `settling` workers before a gate, lease, or status check.
    fn settle_workers(&self) {}
}

/// What a promotion applies and where.
pub struct PromoteFiles<'a> {
    pub parent_worktree: &'a str,
    pub winner_worktree: &'a str,
    pub seed_commit_sha: &'a str,
    pub result_commit_sha: &'a str,
}

/// The files of isolated worktrees.
pub trait SwarmWorktrees: Send + Sync {
    /// Commit everything the worker in `worktree` changed, and return that commit.
    fn snapshot(&self, worker_path: &str, worktree: &str) -> Result<String, ServiceRefusal>;
    /// Apply the winner's changes to the chat's worktree. Returns how many files changed.
    fn promote(&self, files: &PromoteFiles<'_>) -> Result<u32, ServiceRefusal>;
    /// Remove one worktree and what git remembers of it. Removing one already gone is not an error.
    fn prune(&self, parent_worktree: &str, worktree: &str) -> Result<(), ServiceRefusal>;
}
