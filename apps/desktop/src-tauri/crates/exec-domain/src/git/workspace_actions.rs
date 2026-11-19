use std::path::Path;

use crate::reliability::ServiceError;

use super::safe_relative_path;
use super::workspace_history::resolve_commit;
use super::workspace_initialize::{initialize, repository_owner_key};
use super::workspace_lock::WriteOwner;
use super::workspace_process::{
    at_deadline, budget, deadline, has_head, invalid_input, io, root_path, run,
};
use super::workspace_repository::default_push_remote;
use super::workspace_status::{changed, current_revision, files_at, operation_at};
use super::workspace_types::{WorkspaceAction, WorkspaceOperation};

/// The task, rather than the IPC waiter, owns mutation admission. Dropping a
/// timed-out caller never releases the repository while Git is still running.
pub async fn workspace_action(root: &Path, request: WorkspaceAction) -> Result<(), ServiceError> {
    budget(action_inner(root, request)).await
}

async fn action_inner(root: &Path, request: WorkspaceAction) -> Result<(), ServiceError> {
    if matches!(request.operation, WorkspaceOperation::Initialize) {
        return initialize(root, request.expected_revision).await;
    }
    let root = root_path(root).await?;
    let common = run(
        &root,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .await?;
    let common = io(tokio::fs::canonicalize(
        common.trim_end_matches(['\n', '\r']),
    ))
    .await
    .map_err(|_| changed())?;
    let owner = WriteOwner::acquire(repository_owner_key(common)).await?;
    let end = deadline();
    tokio::spawn(at_deadline(end, async move {
        let result = admitted_action(&root, request).await;
        if result
            .as_ref()
            .err()
            .is_some_and(|error| error.code == "git_outcome_unknown")
        {
            // A failed reap never proves physical settlement. Quarantine this
            // bounded admission slot until restart rather than admit a writer.
            std::mem::forget(owner);
        }
        result
    }))
    .await
    .map_err(|_| ServiceError::internal())?
}

async fn admitted_action(root: &Path, request: WorkspaceAction) -> Result<(), ServiceError> {
    if !matches!(request.operation, WorkspaceOperation::Fetch) {
        let expected = request.expected_revision.as_ref().ok_or_else(changed)?;
        if expected.len() != 64 || *expected != current_revision(root).await? {
            return Err(changed());
        }
    }
    execute(root, request.operation).await
}

async fn execute(root: &Path, operation: WorkspaceOperation) -> Result<(), ServiceError> {
    use WorkspaceOperation::*;
    match operation {
        Initialize => Err(invalid_input(
            "Refresh source control before initializing Git.",
        )),
        Stage { paths } => file_action(root, "stage", paths).await,
        Unstage { paths } => file_action(root, "unstage", paths).await,
        Discard { paths } => file_action(root, "discard", paths).await,
        Commit { message } => {
            validate_message(&message, false)?;
            run(root, &["-c", "core.editor=true", "commit", "-m", &message]).await?;
            Ok(())
        }
        Fetch => {
            require_remote(root).await?;
            run(root, &["fetch", "--prune"]).await.map(|_| ())
        }
        Pull => {
            require_remote(root).await?;
            run(root, &["pull", "--ff-only"]).await.map(|_| ())
        }
        Push => {
            require_remote(root).await?;
            let branch = run(root, &["symbolic-ref", "-q", "HEAD"]).await?;
            let upstream = run(
                root,
                &["for-each-ref", "--format=%(upstream)", branch.trim()],
            )
            .await?;
            if upstream.trim().is_empty() {
                let remote = default_push_remote(root, branch.trim()).await?;
                run(root, &["push", "--set-upstream", &remote, "HEAD"]).await?;
            } else {
                run(root, &["push"]).await?;
            }
            Ok(())
        }
        SwitchBranch { branch } => {
            validate_branch(root, &branch).await?;
            switch_branch(root, &branch).await
        }
        CreateBranch { branch } => {
            validate_branch(root, &branch).await?;
            run(root, &["switch", "-c", &branch]).await.map(|_| ())
        }
        RenameBranch { branch } => {
            validate_branch(root, &branch).await?;
            run(root, &["branch", "--move", "--", &branch])
                .await
                .map(|_| ())
        }
        Rebase { base } => {
            if !files_at(root).await?.is_empty() {
                return Err(invalid_input(
                    "Commit or stash your changes before rebasing.",
                ));
            }
            run(root, &["symbolic-ref", "-q", "HEAD"]).await?;
            let oid = resolve_commit(root, &base).await?;
            run(
                root,
                &[
                    "-c",
                    "core.editor=true",
                    "rebase",
                    "--no-autostash",
                    "--no-update-refs",
                    &oid,
                ],
            )
            .await
            .map(|_| ())
        }
        StashSave { message } => {
            validate_message(&message, true)?;
            run(
                root,
                &["stash", "push", "--include-untracked", "-m", &message],
            )
            .await
            .map(|_| ())
        }
        StashApply { reference } => stash_action(root, "apply", &reference).await,
        StashPop { reference } => stash_action(root, "pop", &reference).await,
        StashDrop { reference } => stash_action(root, "drop", &reference).await,
        ContinueOperation | AbortOperation => {
            let name = operation_at(root)
                .await?
                .ok_or_else(|| invalid_input("There is no Git operation to continue or cancel."))?;
            let flag = if matches!(operation, ContinueOperation) {
                "--continue"
            } else {
                "--abort"
            };
            run(root, &["-c", "core.editor=true", &name, flag])
                .await
                .map(|_| ())
        }
    }
}

async fn require_remote(root: &Path) -> Result<(), ServiceError> {
    if run(root, &["remote"]).await?.trim().is_empty() {
        return Err(ServiceError::new("remote_required", "Add a Git remote before syncing. You can still stage and commit changes on this device.", false));
    }
    Ok(())
}

async fn file_action(root: &Path, kind: &str, mut paths: Vec<String>) -> Result<(), ServiceError> {
    if paths.is_empty() || paths.len() > 1_000 {
        return Err(invalid_input("Select between one and 1,000 files."));
    }
    let files = files_at(root).await?;
    let mut rename_sources = Vec::new();
    for path in &paths {
        validate_path(path)?;
        let file = files
            .iter()
            .find(|file| file.path == *path)
            .ok_or_else(changed)?;
        if kind == "unstage" {
            if file.index_status == "U"
                || file.worktree_status == "U"
                || matches!(
                    (file.index_status.as_str(), file.worktree_status.as_str()),
                    ("A", "A") | ("D", "D")
                )
            {
                return Err(invalid_input("Resolve this file and stage it before continuing. Unstage is unavailable while it has conflicts."));
            }
            if let Some(previous) = &file.previous_path {
                validate_path(previous)?;
                rename_sources.push(previous.clone());
            }
        }
        if kind == "discard" {
            // Restore only tracked content. Untracked deletion belongs to the
            // existing recoverable Trash flow, never to Git's destructive clean.
            if file.index_status == "?" {
                return Err(invalid_input(
                    "Move untracked files to Trash from Files instead of discarding them.",
                ));
            }
        }
    }
    paths.extend(rename_sources);
    paths.sort();
    paths.dedup();
    let mut args = match kind {
        "stage" => vec!["add", "--all", "--"],
        "unstage" if has_head(root).await? => vec!["restore", "--staged", "--"],
        "unstage" => vec!["rm", "--cached", "--force", "--ignore-unmatch", "--"],
        _ => vec!["restore", "--worktree", "--"],
    };
    args.extend(paths.iter().map(String::as_str));
    run(root, &args).await.map(|_| ())
}

pub(super) fn validate_path(path: &str) -> Result<(), ServiceError> {
    if path.is_empty()
        || path.len() > 4_096
        || path.contains('\0')
        || path.split('/').any(|v| v.eq_ignore_ascii_case(".git"))
    {
        return Err(invalid_input("Choose a valid repository file."));
    }
    safe_relative_path(path).map(|_| ())
}

fn validate_message(message: &str, allow_empty: bool) -> Result<(), ServiceError> {
    if message.len() > 65_536
        || message.contains('\0')
        || (!allow_empty && message.trim().is_empty())
    {
        return Err(invalid_input(
            "Enter a message of no more than 65,536 characters.",
        ));
    }
    Ok(())
}

async fn validate_branch(root: &Path, branch: &str) -> Result<(), ServiceError> {
    if branch.len() > 255
        || branch.is_empty()
        || branch.starts_with('-')
        || branch.contains('\0')
        || branch.contains("@{")
    {
        return Err(invalid_input("Enter a valid branch name."));
    }
    run(root, &["check-ref-format", "--branch", branch])
        .await
        .map_err(|_| invalid_input("Enter a valid branch name."))?;
    Ok(())
}

async fn stash_action(root: &Path, action: &str, reference: &str) -> Result<(), ServiceError> {
    let number = reference
        .strip_prefix("stash@{")
        .and_then(|v| v.strip_suffix('}'));
    if !number
        .is_some_and(|v| !v.is_empty() && v.len() <= 6 && v.bytes().all(|c| c.is_ascii_digit()))
    {
        return Err(invalid_input("Choose a stash from source control."));
    }
    run(root, &["stash", action, reference]).await.map(|_| ())
}

async fn switch_branch(root: &Path, branch: &str) -> Result<(), ServiceError> {
    let local = format!("refs/heads/{branch}");
    let remote = format!("refs/remotes/{branch}");
    let refs = run(
        root,
        &["for-each-ref", "--format=%(refname)", &local, &remote],
    )
    .await?;
    if refs.lines().any(|value| value == local) {
        run(root, &["switch", "--no-guess", "--", branch]).await?;
    } else if refs.lines().any(|value| value == remote) {
        run(root, &["switch", "--track", "--", branch]).await?;
    } else {
        return Err(invalid_input(
            "That branch is no longer available. Refresh source control.",
        ));
    }
    Ok(())
}
