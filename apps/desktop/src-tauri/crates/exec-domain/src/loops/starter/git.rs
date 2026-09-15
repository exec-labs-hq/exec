use std::ffi::OsString;
use std::path::Path;

use crate::operation::policy;
use crate::operation::process::{self, ProcessSpec};
use crate::operation::OperationCancellation;

#[derive(Debug)]
pub enum GitFailure {
    /// The repository is not where Exec last saw it.
    Missing,
    Denied,
    Other,
}

/// Run one bounded Git command.
///
/// This is the only external process this module starts, and it is always `git`.
/// Prompts are disabled: a background Run must never block on a credential
/// prompt nobody is present to answer.
pub async fn git(
    repository: &Path,
    args: Vec<OsString>,
    cancellation: &OperationCancellation,
) -> Result<(), GitFailure> {
    git_stdout_raw(repository, args, policy::WORKTREE, cancellation)
        .await
        .map(|_| ())
}

/// One bounded, read-only Git question, and its answer.
pub async fn git_stdout<const N: usize>(
    directory: &Path,
    args: [&str; N],
    cancellation: &OperationCancellation,
) -> Result<String, GitFailure> {
    git_stdout_raw(
        directory,
        args.iter().map(OsString::from).collect(),
        // Asking Git what a directory is takes milliseconds. A long budget here
        // would turn an unreadable disk into a five-minute stall inside a Run.
        policy::FINITE_GIT,
        cancellation,
    )
    .await
}

async fn git_stdout_raw(
    repository: &Path,
    args: Vec<OsString>,
    policy: crate::operation::policy::OperationPolicy,
    cancellation: &OperationCancellation,
) -> Result<String, GitFailure> {
    if !repository.exists() {
        return Err(GitFailure::Missing);
    }
    let mut all = vec![OsString::from("-C"), repository.as_os_str().to_owned()];
    all.extend(args);
    // The cancellation belongs to the lease. When the lease is lost the process
    // is terminated, so a worker that no longer owns this Run stops writing to
    // its workspace instead of racing whoever reclaimed it.
    let output = process::run(
        ProcessSpec::new("git", policy)
            .args(all)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "Never")
            .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes"),
        Some(cancellation.clone()),
    )
    .await
    .map_err(|_| GitFailure::Other)?;
    if output.exit_code == Some(0) {
        return Ok(output.stdout);
    }
    let text = format!("{} {}", output.stdout, output.stderr).to_lowercase();
    if text.contains("permission denied") || text.contains("read-only file system") {
        return Err(GitFailure::Denied);
    }
    Err(GitFailure::Other)
}
