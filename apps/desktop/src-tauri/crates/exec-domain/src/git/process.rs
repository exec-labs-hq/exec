use std::ffi::OsString;
use std::path::Path;

use crate::operation::policy;
use crate::operation::process::{self, ProcessFailure, ProcessSpec};
use crate::reliability::ServiceError;

pub const GIT_READ_OUTPUT_LIMIT: usize = 8 * 1024 * 1024;
/// One supervised Git invocation against a repository or worktree.
///
/// `index` points `GIT_INDEX_FILE` at an Exec-owned temporary index. Passing
/// `None` leaves Git's normal index resolution alone; passing a path is how
/// review capture stages content without ever reading or writing the person's
/// real index. It is a parameter rather than an ambient environment variable so
/// no unrelated Git call can inherit it by accident.
pub async fn git_spec(
    repo: &Path,
    args: Vec<OsString>,
    index: Option<&Path>,
    policy: policy::OperationPolicy,
    output_limit: usize,
) -> Result<crate::operation::process::ProcessOutput, ProcessFailure> {
    let mut command_args = vec![OsString::from("-C"), repo.as_os_str().to_owned()];
    command_args.extend(args);
    let mut spec = ProcessSpec::new("git", policy)
        .args(command_args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
        .output_limit_bytes(output_limit);
    if let Some(index) = index {
        spec = spec.env("GIT_INDEX_FILE", index.as_os_str().to_owned());
    }
    process::run(spec, None).await
}

pub async fn git_output(repo: &Path, args: Vec<OsString>) -> Result<String, ProcessFailure> {
    git_spec(repo, args, None, policy::FINITE_GIT, GIT_READ_OUTPUT_LIMIT)
        .await
        .map(|output| output.stdout)
}

pub async fn git(repo: &Path, args: &[&str]) -> Result<String, ServiceError> {
    git_raw(repo, args)
        .await
        .map(|output| output.trim().to_string())
}

pub async fn current_head(repo: &Path) -> Result<String, ServiceError> {
    git(repo, &["rev-parse", "HEAD"]).await
}

/// Stable, read-only identity used to prove that a planning session did not
/// change the repository it inspected. `--no-optional-locks` prevents the
/// audit itself from refreshing the index or otherwise changing repository
/// metadata.
pub async fn repository_fingerprint(repo: &Path) -> Result<String, ServiceError> {
    let head = git_raw(repo, &["--no-optional-locks", "rev-parse", "HEAD"]).await?;
    let status = git_raw(
        repo,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ],
    )
    .await?;
    Ok(format!("{}\0{}", head.trim(), status))
}

pub async fn planning_base_stamp(
    repo: &Path,
    base_branch: &str,
) -> Result<(String, String, bool), ServiceError> {
    let planned_against_commit = git(repo, &["--no-optional-locks", "rev-parse", "HEAD"]).await?;
    let base_commit = git(repo, &["--no-optional-locks", "rev-parse", base_branch])
        .await
        .unwrap_or_else(|_| planned_against_commit.clone());
    let working_tree_dirty = !git(repo, &["--no-optional-locks", "status", "--porcelain=v1"])
        .await?
        .is_empty();
    Ok((base_commit, planned_against_commit, working_tree_dirty))
}

/// Machine-oriented Git output must not be trimmed because `-z` makes record
/// boundaries explicit and file names may themselves contain whitespace.
pub async fn git_raw(repo: &Path, args: &[&str]) -> Result<String, ServiceError> {
    git_output(repo, args.iter().map(OsString::from).collect())
        .await
        .map_err(|failure| *failure.error)
}
pub fn missing_object(failure: &ProcessFailure) -> bool {
    failure.output.as_ref().is_some_and(|output| {
        let detail = format!("{}\n{}", output.stdout, output.stderr);
        detail.contains("does not exist")
            || detail.contains("exists on disk, but not in")
            || detail.contains("Not a valid object name")
            || detail.contains("Needed a single revision")
            || detail.contains("unknown revision or path")
    })
}

pub async fn rev_parse_optional(root: &Path, spec: String) -> Result<Option<String>, ServiceError> {
    match git_output(
        root,
        vec!["rev-parse".into(), "--verify".into(), spec.into()],
    )
    .await
    {
        Ok(value) => Ok(Some(value.trim().to_string())),
        Err(failure) if missing_object(&failure) => Ok(None),
        Err(failure) => Err(*failure.error),
    }
}
