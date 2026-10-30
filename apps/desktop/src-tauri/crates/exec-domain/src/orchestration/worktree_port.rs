//! The real files behind [`SwarmWorktrees`]: git and the filesystem, under the supervised runner.

use std::path::Path;

use tokio::runtime::Handle;

use super::refusal::ServiceRefusal;
use super::service::{PromoteFiles, SwarmWorktrees};
use super::worktree_swarm::{
    promote_rsi_winner, prune_rsi_worktree, snapshot_rsi_result, PromoteRequest,
};
use crate::paths::drafts_path_for_worktree;
use crate::reliability::ServiceError;

/// Runs the asynchronous worktree operations from the hub's worker threads.
pub struct RsiWorktrees {
    runtime: Handle,
}

impl RsiWorktrees {
    pub fn new(runtime: Handle) -> Self {
        Self { runtime }
    }
}

/// A failure the caller can read. The detail stays in the logs, not in the refusal.
fn refusal(failure: ServiceError) -> ServiceRefusal {
    match failure.code.as_str() {
        "promotion_conflict" => {
            ServiceRefusal::new("promotion_conflict").with("detail", failure.message)
        }
        "invalid_winner_path" => ServiceRefusal::new("invalid_winner_path"),
        _ => ServiceRefusal::new("transient"),
    }
}

impl SwarmWorktrees for RsiWorktrees {
    fn snapshot(&self, worker_path: &str, worktree: &str) -> Result<String, ServiceRefusal> {
        self.runtime
            .block_on(snapshot_rsi_result(Path::new(worktree), worker_path))
            .map_err(refusal)
    }

    fn promote(&self, files: &PromoteFiles<'_>) -> Result<u32, ServiceRefusal> {
        let (parent, winner) = (
            Path::new(files.parent_worktree),
            Path::new(files.winner_worktree),
        );
        let parent_drafts = drafts_path_for_worktree(parent);
        let winner_drafts = drafts_path_for_worktree(winner);
        self.runtime
            .block_on(promote_rsi_winner(&PromoteRequest {
                parent_worktree: parent,
                parent_drafts: parent_drafts.as_deref(),
                winner_worktree: winner,
                winner_drafts: winner_drafts.as_deref(),
                seed_commit_sha: files.seed_commit_sha,
                result_commit_sha: files.result_commit_sha,
            }))
            .map(|receipt| receipt.changed_files)
            .map_err(refusal)
    }

    fn prune(&self, parent_worktree: &str, worktree: &str) -> Result<(), ServiceRefusal> {
        self.runtime
            .block_on(prune_rsi_worktree(
                Path::new(parent_worktree),
                Path::new(worktree),
            ))
            .map_err(refusal)
    }
}
