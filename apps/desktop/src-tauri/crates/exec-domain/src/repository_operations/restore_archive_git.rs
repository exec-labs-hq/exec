use super::*;

mod checkout;
use checkout::verify_checkout;

/// Restore the recorded snapshot without resetting branches or replacing files.
pub(super) async fn restore(
    operations: &Arc<dyn Operations>,
    id: &str,
    visible: &VisibleRoots,
    private: &PrivateRoots,
    repository: &Repository,
    thread: &Thread,
    cancellation: OperationCancellation,
) -> Result<(), ServiceError> {
    let commit = thread
        .archive_commit
        .as_deref()
        .filter(|value| {
            matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
        .ok_or_else(|| {
            safe_error(
                "snapshot_unavailable",
                "This archive has no saved files to restore. Its chat history has been kept.",
                false,
            )
        })?;
    let path = PathBuf::from(&thread.worktree_path);
    validate_path(&visible.worktrees, &path, &thread.id).await?;
    let repo = Path::new(&repository.path);
    let branch = format!("refs/heads/{}", thread.branch);
    let archive = format!("refs/exec-archive-heads/{}", thread.id);
    let check = |args: Vec<OsString>| {
        git_command(
            operations,
            id,
            Some(repo),
            args,
            Some(cancellation.clone()),
            policy::FINITE_GIT,
            "checking_archive",
            "Checking saved work tree...",
        )
    };
    check(vec!["check-ref-format".into(), branch.clone().into()])
        .await
        .map_err(|_| conflict("The saved branch name is not valid."))?;
    let saved = check(vec!["rev-parse".into(), "--verify".into(), archive.into()])
        .await
        .map_err(|_| {
            safe_error(
                "snapshot_unavailable",
                "The saved snapshot is no longer available.",
                false,
            )
        })?;
    if saved.stdout_truncated || saved.stdout.trim() != commit {
        return Err(safe_error(
            "archive_snapshot_changed",
            "The saved snapshot has changed. Its files have been kept.",
            false,
        ));
    }
    let branch_head = check(vec![
        "rev-parse".into(),
        "--verify".into(),
        "--quiet".into(),
        branch.clone().into(),
    ])
    .await;
    let has_branch = match branch_head {
        Ok(output) if !output.stdout_truncated && output.stdout.trim() == commit => true,
        Ok(_) => {
            return Err(safe_error(
                "archive_branch_changed",
                "This branch has changed since archiving. Its files have been kept.",
                false,
            ))
        }
        Err(failure)
            if failure.kind == ProcessFailureKind::Exit
                && failure.output.as_ref().and_then(|output| output.exit_code) == Some(1) =>
        {
            false
        }
        Err(failure) => return Err(*failure.error),
    };
    let listing = check(vec![
        "worktree".into(),
        "list".into(),
        "--porcelain".into(),
        "-z".into(),
    ])
    .await
    .map_err(|failure| *failure.error)?;
    if listing.stdout_truncated {
        return Err(conflict(
            "The project's work trees could not be fully checked.",
        ));
    }
    if registered(&listing.stdout, &thread.worktree_path, commit, &branch)? {
        // A previous restore may have completed Git before its durable write.
        // Verify the checkout itself, preserving any subsequent user edits.
        verify_checkout(operations, id, repo, &path, commit, &branch).await?;
        return Ok(());
    }
    if listing
        .stdout
        .split('\0')
        .any(|field| field == format!("branch {branch}"))
    {
        return Err(safe_error(
            "archive_branch_in_use",
            "This branch is open in another work tree. Close it before restoring.",
            false,
        ));
    }
    match tokio::fs::symlink_metadata(&path).await {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Ok(_) => super::restore_archive_leftovers::preserve(private, &path, &thread.id).await?,
        Err(_) => return Err(io_error("The original folder could not be checked.")),
    }
    let parent = path.parent().ok_or_else(db_error)?;
    tokio::fs::create_dir_all(parent)
        .await
        .map_err(|_| io_error("The work tree folder could not be created."))?;
    validate_path(&visible.worktrees, &path, &thread.id).await?;
    let mut args = vec!["worktree".into(), "add".into()];
    if !has_branch {
        args.extend(["-b".into(), thread.branch.clone().into()]);
    }
    args.extend([
        "--".into(),
        path.as_os_str().to_owned(),
        if has_branch {
            thread.branch.clone().into()
        } else {
            commit.into()
        },
    ]);
    git_command(
        operations,
        id,
        Some(repo),
        args,
        Some(cancellation),
        policy::WORKTREE,
        "restoring_archive",
        "Restoring saved files...",
    )
    .await
    .map_err(|failure| *failure.error)?;
    // Successful creation is past the cancellation boundary: validate and
    // settle the archive marker instead of leaving a usable checkout hidden.
    verify_checkout(operations, id, repo, &path, commit, &branch).await
}

fn conflict(message: &str) -> ServiceError {
    safe_error("archive_conflict", message, false)
}

pub(super) async fn validate_path(
    root: &Path,
    path: &Path,
    thread_id: &str,
) -> Result<(), ServiceError> {
    if !path.is_absolute()
        || !path.starts_with(root)
        || path == root
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
        || path
            .strip_prefix(root)
            .map_err(|_| db_error())?
            .components()
            .count()
            != 2
        || path.file_name().and_then(|name| name.to_str()) != Some(thread_id)
    {
        return Err(conflict(
            "The original work tree location could not be safely restored.",
        ));
    }
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component);
        match tokio::fs::symlink_metadata(&current).await {
            Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
                return Err(conflict(
                    "The original work tree location could not be safely restored.",
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err(io_error(
                    "The original work tree location could not be checked.",
                ))
            }
        }
    }
    Ok(())
}

fn registered(listing: &str, path: &str, commit: &str, branch: &str) -> Result<bool, ServiceError> {
    let mut fields = listing.split('\0').peekable();
    while let Some(field) = fields.next() {
        if field.strip_prefix("worktree ") != Some(path) {
            continue;
        }
        let mut found_head = false;
        let mut found_branch = false;
        while fields
            .peek()
            .is_some_and(|value| !value.starts_with("worktree "))
        {
            let value = fields.next().unwrap_or_default();
            found_head |= value.strip_prefix("HEAD ") == Some(commit);
            found_branch |= value.strip_prefix("branch ") == Some(branch);
        }
        return if found_head && found_branch {
            Ok(true)
        } else {
            Err(conflict("The original folder is registered to a different checkout. Its files have been kept."))
        };
    }
    Ok(false)
}
