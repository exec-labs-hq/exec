use super::*;

/// Extract the default branch only from Git's symbolic remote-HEAD form.
/// Other output is treated as unavailable rather than becoming a ref argument.
pub fn remote_default_branch(output: &str) -> Option<String> {
    let branch = output.trim().strip_prefix("origin/")?;
    valid_branch_name(branch).then(|| branch.to_string())
}

pub fn valid_branch_name(branch: &str) -> bool {
    !branch.is_empty()
        && branch.len() <= 512
        && !branch.starts_with('-')
        && !branch.contains("..")
        && !branch.ends_with('.')
        && branch.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '/' | '_' | '-' | '.')
        })
}

/// Prefer the discovered remote default, then the repository's persisted
/// branch. Fetch failure is an offline condition, not permission to invent a
/// base; a cancelled fetch remains terminal.
pub(super) async fn resolve_worktree_base(
    operations: &Arc<dyn Operations>,
    operation_id: &str,
    repository: &Path,
    persisted_default: &str,
    cancellation: OperationCancellation,
) -> Result<String, ServiceError> {
    let remote_head = git_command(
        operations,
        operation_id,
        Some(repository),
        vec![
            "symbolic-ref".into(),
            "--quiet".into(),
            "--short".into(),
            "refs/remotes/origin/HEAD".into(),
        ],
        Some(cancellation.clone()),
        policy::WORKTREE,
        "discover_default_branch",
        "Reading the default branch…",
    )
    .await
    .ok()
    .and_then(|output| remote_default_branch(&output.stdout));
    let default_branch = remote_head.unwrap_or_else(|| persisted_default.to_string());
    if !valid_branch_name(&default_branch) {
        return Err(safe_error(
            "invalid_repository",
            "The repository default branch could not be determined.",
            false,
        ));
    }

    let refspec = format!("refs/heads/{default_branch}:refs/remotes/origin/{default_branch}");
    if let Err(failure) = git_command(
        operations,
        operation_id,
        Some(repository),
        vec![
            "fetch".into(),
            "--no-tags".into(),
            "origin".into(),
            refspec.into(),
        ],
        Some(cancellation.clone()),
        policy::WORKTREE_FETCH,
        "fetch_default_branch",
        "Checking for the latest default branch…",
    )
    .await
    {
        if matches!(failure.kind, ProcessFailureKind::Cancelled) {
            return Err(*failure.error);
        }
    }

    let remote_ref = format!("origin/{default_branch}");
    let remote_exists = git_command(
        operations,
        operation_id,
        Some(repository),
        vec![
            "rev-parse".into(),
            "--verify".into(),
            format!("{remote_ref}^{{commit}}").into(),
        ],
        Some(cancellation.clone()),
        policy::WORKTREE,
        "resolve_worktree_base",
        "Resolving the worktree base…",
    )
    .await
    .is_ok();
    if remote_exists {
        return Ok(remote_ref);
    }
    let local_exists = git_command(
        operations,
        operation_id,
        Some(repository),
        vec![
            "rev-parse".into(),
            "--verify".into(),
            format!("{default_branch}^{{commit}}").into(),
        ],
        Some(cancellation),
        policy::WORKTREE,
        "resolve_worktree_base",
        "Resolving the worktree base…",
    )
    .await
    .is_ok();
    if local_exists {
        Ok(default_branch)
    } else {
        Err(safe_error(
            "worktree_base_unavailable",
            "Exec could not find the repository's default branch. Connect to the repository remote, then try again.",
            true,
        ))
    }
}
