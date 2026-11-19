use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::time::Instant;

use crate::operation::policy::{OperationPolicy, FINITE_GIT, FINITE_GIT_MUTATION};
use crate::operation::process::{ProcessFailure, ProcessFailureKind, ProcessOutput};
use crate::reliability::ServiceError;

use super::{git_spec, GIT_READ_OUTPUT_LIMIT};

tokio::task_local! {
    static DEADLINE: Instant;
}

pub(super) fn deadline() -> Instant {
    DEADLINE
        .try_with(|value| *value)
        .unwrap_or_else(|_| Instant::now() + Duration::from_secs(32))
}

pub(super) async fn budget<T>(future: impl Future<Output = T>) -> T {
    at_deadline(Instant::now() + Duration::from_secs(32), future).await
}

pub(super) async fn at_deadline<T>(end: Instant, future: impl Future<Output = T>) -> T {
    DEADLINE.scope(end, future).await
}

pub(super) async fn io<T>(future: impl Future<Output = std::io::Result<T>>) -> std::io::Result<T> {
    tokio::time::timeout_at(deadline(), future)
        .await
        .map_err(|_| {
            std::io::Error::new(std::io::ErrorKind::TimedOut, "repository read timed out")
        })?
}

pub(super) async fn run(root: &Path, args: &[&str]) -> Result<String, ServiceError> {
    output(root, args)
        .await
        .map_err(|failure| {
            if failure.kind == ProcessFailureKind::Termination {
                ServiceError::new("git_outcome_unknown", "Source control could not confirm this action finished. Restart Exec before trying again.", false)
            } else {
                *failure.error
            }
        })
        .and_then(checked_output)
}

pub(super) async fn output(root: &Path, args: &[&str]) -> Result<ProcessOutput, ProcessFailure> {
    let remaining = deadline().saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(ProcessFailure {
            kind: ProcessFailureKind::HardTimeout,
            error: Box::new(ServiceError::new(
                "timed_out",
                "Source control took too long. Refresh before trying again.",
                true,
            )),
            output: None,
        });
    }
    let policy = command_policy(args, remaining);
    let mut values = vec![
        "--no-pager",
        "--literal-pathspecs",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "color.ui=never",
    ];
    if read_only(args) {
        values.push("--no-optional-locks");
    }
    values.extend_from_slice(args);
    git_spec(
        root,
        values.into_iter().map(Into::into).collect(),
        None,
        policy,
        GIT_READ_OUTPUT_LIMIT,
    )
    .await
}

pub(super) fn command_policy(args: &[&str], remaining: Duration) -> OperationPolicy {
    let mut policy = if read_only(args) {
        FINITE_GIT
    } else {
        FINITE_GIT_MUTATION
    };
    policy.hard_timeout = policy.hard_timeout.min(remaining);
    policy.inactivity_timeout = policy.inactivity_timeout.min(remaining);
    policy
}

fn read_only(args: &[&str]) -> bool {
    let mut values = args.iter().copied();
    while let Some(value) = values.next() {
        if value == "-c" {
            values.next();
        } else if !value.starts_with('-') {
            return matches!(
                value,
                "diff"
                    | "diff-files"
                    | "status"
                    | "for-each-ref"
                    | "log"
                    | "show"
                    | "rev-parse"
                    | "ls-files"
                    | "symbolic-ref"
                    | "check-ref-format"
                    | "merge-base"
            ) || (value == "stash" && values.next() == Some("list"))
                || (value == "remote" && values.next().is_none())
                || (value == "config" && values.next() == Some("--get"));
        }
    }
    false
}

pub(super) fn checked_output(output: ProcessOutput) -> Result<String, ServiceError> {
    if output.stdout_truncated || output.stderr_truncated {
        Err(ServiceError::new(
            "output_too_large",
            "This repository has too much information to display at once.",
            false,
        ))
    } else {
        Ok(output.stdout)
    }
}

pub(super) async fn root_path(root: &Path) -> Result<PathBuf, ServiceError> {
    let actual = run(root, &["rev-parse", "--show-toplevel"]).await?;
    let requested = io(tokio::fs::canonicalize(root))
        .await
        .map_err(|_| invalid_root())?;
    let actual = io(tokio::fs::canonicalize(
        actual.trim_end_matches(['\n', '\r']),
    ))
    .await
    .map_err(|_| invalid_root())?;
    if requested != actual {
        return Err(invalid_root());
    }
    Ok(actual)
}

pub(super) async fn has_head(root: &Path) -> Result<bool, ServiceError> {
    match output(root, &["rev-parse", "--verify", "--quiet", "HEAD"]).await {
        Ok(result) => checked_output(result).map(|_| true),
        Err(failure) if failure.output.as_ref().and_then(|out| out.exit_code) == Some(1) => {
            Ok(false)
        }
        Err(failure) => Err(*failure.error),
    }
}

pub(super) fn invalid_input(message: &str) -> ServiceError {
    ServiceError::new("invalid_input", message, false)
}

fn invalid_root() -> ServiceError {
    invalid_input("Choose the repository root to use source control.")
}
