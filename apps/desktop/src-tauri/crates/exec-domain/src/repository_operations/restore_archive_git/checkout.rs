use super::*;

pub(super) async fn verify_checkout(
    operations: &Arc<dyn Operations>,
    id: &str,
    repo: &Path,
    path: &Path,
    commit: &str,
    branch: &str,
) -> Result<(), ServiceError> {
    let head = check(
        operations,
        id,
        path,
        vec!["rev-parse".into(), "--verify".into(), "HEAD".into()],
    )
    .await?;
    let current_branch = check(
        operations,
        id,
        path,
        vec!["symbolic-ref".into(), "HEAD".into()],
    )
    .await?;
    let common_args = vec![
        "rev-parse".into(),
        "--path-format=absolute".into(),
        "--git-common-dir".into(),
    ];
    let project = check(operations, id, repo, common_args.clone()).await?;
    let checkout = check(operations, id, path, common_args).await?;
    if [
        head.stdout_truncated,
        current_branch.stdout_truncated,
        project.stdout_truncated,
        checkout.stdout_truncated,
    ]
    .contains(&true)
        || head.stdout.trim() != commit
        || current_branch.stdout.trim() != branch
        || project.stdout.trim() != checkout.stdout.trim()
    {
        return Err(conflict(
            "The original folder does not match the saved work tree. Its files have been kept.",
        ));
    }
    // An interrupted checkout can already have HEAD but still be missing
    // tracked files. Never mark it active based on its reference alone.
    let status = check(
        operations,
        id,
        path,
        vec![
            "status".into(),
            "--porcelain=v1".into(),
            "--untracked-files=all".into(),
        ],
    )
    .await?;
    if status.stdout_truncated || !status.stdout.trim().is_empty() {
        return Err(conflict("The restored folder has changes or incomplete files. Its files and archive have been kept."));
    }
    Ok(())
}

async fn check(
    operations: &Arc<dyn Operations>,
    id: &str,
    cwd: &Path,
    args: Vec<OsString>,
) -> Result<process::ProcessOutput, ServiceError> {
    git_command(
        operations,
        id,
        Some(cwd),
        args,
        None,
        policy::FINITE_GIT,
        "checking_restore",
        "Checking restored files...",
    )
    .await
    .map_err(|_| conflict("The restored files could not be verified. The archive has been kept."))
}
