//! Isolated child worktrees for a swarm whose workers race.
//!
//! Each competing worker gets a git worktree of its own under
//! `<worktrees>/.rsi/<run>/<worker>`, seeded with everything the parent has:
//! committed state, uncommitted tracked edits, untracked files, and the plans,
//! canvases, artifacts, drafts, `.env*`, and `node_modules` that git does not
//! carry. Seeding is committed, so the worker's own changes are exactly the diff
//! from that seed to its result, and that diff applies cleanly to a parent that
//! already holds the same edits.
//!
//! Every git call goes through the supervised runner with a discrete argument
//! array. Nothing here runs a shell.

mod cow_overlay;
mod promote;
mod prune;
mod seed;

use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub use cow_overlay::{copy_tree, cow_clone_tree};
pub use promote::{promote_rsi_winner, PromoteReceipt, PromoteRequest};
pub use prune::{prune_rsi_cohort, prune_rsi_worktree, sweep_orphaned_rsi_dirs};

use super::delegation_policy::MAX_RSI_WORKTREES_PER_COHORT;
use crate::git::git_spec;
use crate::operation::policy;
use crate::paths::{allocate_rsi_child_worktree_path, drafts_path_for_worktree, VisibleRoots};
use crate::reliability::ServiceError;

/// The largest git output read, which bounds a binary patch held in memory.
const GIT_OUTPUT_LIMIT: usize = 64 * 1024 * 1024;

pub struct RsiWorktreeSpec<'a> {
    pub visible_roots: &'a VisibleRoots,
    pub parent_worktree: &'a Path,
    pub run_id: &'a str,
    pub worker_id: &'a str,
    /// 0 to 3, which fixes the worker's port offset.
    pub slot_index: u8,
    /// Branch from this commit instead of the parent's current state.
    pub base_commit_sha: Option<&'a str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreatedRsiWorktree {
    pub child_worktree_path: PathBuf,
    pub child_drafts_path: PathBuf,
    pub base_commit_sha: String,
    /// The commit of the seeded state. The worker's changes are the diff from here.
    pub seed_commit_sha: String,
    pub port_offset: u16,
}

/// Whether `text` is 7 to 40 lowercase hex characters, so it can never be read as a git option.
pub fn is_commit_id(text: &str) -> bool {
    (7..=40).contains(&text.len()) && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The offset a worker in `slot_index` adds to a dev server's port: 10, 20, 30, 40.
pub fn port_offset(slot_index: u8) -> Option<u16> {
    (i64::from(slot_index) < MAX_RSI_WORKTREES_PER_COHORT).then(|| (u16::from(slot_index) + 1) * 10)
}

pub(crate) fn error(code: &str, message: &str) -> ServiceError {
    ServiceError::new(code, message, false)
}

pub(crate) async fn git_in(repo: &Path, args: Vec<OsString>) -> Result<String, ServiceError> {
    git_spec(repo, args, None, policy::WORKTREE, GIT_OUTPUT_LIMIT)
        .await
        .map(|output| output.stdout)
        .map_err(|failure| *failure.error)
}

pub(crate) fn args<const N: usize>(parts: [&str; N]) -> Vec<OsString> {
    parts.into_iter().map(OsString::from).collect()
}

/// Create, seed, and commit a child worktree. On any failure nothing is left behind.
pub async fn create_rsi_child_worktree(
    spec: &RsiWorktreeSpec<'_>,
) -> Result<CreatedRsiWorktree, ServiceError> {
    let port_offset = port_offset(spec.slot_index).ok_or_else(|| {
        ServiceError::new(
            "worktree_cohort_full",
            "All isolated worktrees are in use.",
            true,
        )
    })?;
    let parent = spec.parent_worktree;
    let head = git_in(parent, args(["rev-parse", "--verify", "HEAD"])).await?;
    let head = head.trim().to_string();
    let base = match spec.base_commit_sha {
        None => head.clone(),
        Some(sha) => resolve_base(parent, sha).await?,
    };
    let child = allocate_rsi_child_worktree_path(spec.visible_roots, spec.run_id, spec.worker_id);
    let child_drafts = drafts_path_for_worktree(&child).ok_or_else(|| {
        error(
            "invalid_worktree_path",
            "The isolated worktree path is not valid.",
        )
    })?;
    if let Some(run_dir) = child.parent() {
        tokio::fs::create_dir_all(run_dir).await.map_err(|_| {
            error(
                "worktree_create_failed",
                "The isolated worktree folder could not be created.",
            )
        })?;
    }
    let add = vec![
        OsString::from("worktree"),
        OsString::from("add"),
        OsString::from("--detach"),
        child.as_os_str().to_owned(),
        OsString::from(&base),
    ];
    git_in(parent, add).await?;
    let from_head = base == head;
    let seeded = seed::seed(parent, &child, &child_drafts, from_head).await;
    match seeded {
        Ok(seed_commit_sha) => Ok(CreatedRsiWorktree {
            child_worktree_path: child,
            child_drafts_path: child_drafts,
            base_commit_sha: base,
            seed_commit_sha,
            port_offset,
        }),
        Err(failure) => {
            prune::remove_child(parent, &child, &child_drafts).await?;
            Err(failure)
        }
    }
}

/// The full id of the commit `sha` names, or `invalid_base_commit`.
async fn resolve_base(parent: &Path, sha: &str) -> Result<String, ServiceError> {
    let invalid = || error("invalid_base_commit", "That base commit does not exist.");
    if !is_commit_id(sha) {
        return Err(invalid());
    }
    let revision = format!("{sha}^{{commit}}");
    git_in(parent, args(["rev-parse", "--verify", &revision]))
        .await
        .map(|resolved| resolved.trim().to_string())
        .map_err(|_| invalid())
}

/// Commit everything a worker changed so its end state is one immutable commit,
/// and return that commit. The commit lives in the shared object store, so it
/// outlives the worktree folder and can seed a later round.
pub async fn snapshot_rsi_result(
    child_worktree: &Path,
    worker_path: &str,
) -> Result<String, ServiceError> {
    seed::commit_all(child_worktree, &format!("exec-rsi: snapshot {worker_path}")).await
}
