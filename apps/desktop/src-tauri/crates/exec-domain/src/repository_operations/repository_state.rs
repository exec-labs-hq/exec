use super::*;

/// True when `path` is already inside a Git work tree.
///
/// Probed separately from [`ensure_repository`] so the caller knows whether a
/// later `git init` made the resulting `.git` directory operation-owned, and
/// therefore safe to remove during compensation.
pub(super) async fn is_repository(
    operations: &Arc<dyn Operations>,
    operation_id: &str,
    path: &Path,
    cancellation: OperationCancellation,
) -> bool {
    git_command(
        operations,
        operation_id,
        Some(path),
        vec!["rev-parse".into(), "--is-inside-work-tree".into()],
        Some(cancellation),
        policy::REGISTER_REPOSITORY,
        "inspect_repository",
        "Inspecting repository…",
    )
    .await
    .map(|output| output.stdout.trim() == "true")
    .unwrap_or(false)
}

/// Remove only the repository metadata this operation created.
///
/// Scoped to `<repository>/.git` and only ever called when the folder was proven
/// not to be a repository beforehand, so user files are never deleted.
pub(super) async fn cleanup_created_repository(path: &Path) -> bool {
    let git_dir = path.join(".git");
    match tokio::time::timeout(
        policy::REGISTER_REPOSITORY.cleanup_timeout,
        tokio::fs::remove_dir_all(&git_dir),
    )
    .await
    {
        Ok(Ok(())) => true,
        Ok(Err(error)) => error.kind() == std::io::ErrorKind::NotFound,
        Err(_) => false,
    }
}

pub(super) async fn ensure_repository(
    operations: &Arc<dyn Operations>,
    operation_id: &str,
    path: &Path,
    cancellation: OperationCancellation,
    was_repository: bool,
) -> Result<String, ProcessFailure> {
    if !was_repository {
        let init = git_command(
            operations,
            operation_id,
            Some(path),
            vec!["init".into(), "-b".into(), "main".into()],
            Some(cancellation.clone()),
            policy::REGISTER_REPOSITORY,
            "initialize_repository",
            "Initializing Git repository…",
        )
        .await;
        if init.is_err() {
            git_command(
                operations,
                operation_id,
                Some(path),
                vec!["init".into()],
                Some(cancellation.clone()),
                policy::REGISTER_REPOSITORY,
                "initialize_repository",
                "Initializing Git repository…",
            )
            .await?;
            git_command(
                operations,
                operation_id,
                Some(path),
                vec!["branch".into(), "-M".into(), "main".into()],
                Some(cancellation.clone()),
                policy::REGISTER_REPOSITORY,
                "initialize_repository",
                "Creating the main branch…",
            )
            .await?;
        }
    }

    let head = git_command(
        operations,
        operation_id,
        Some(path),
        vec!["rev-parse".into(), "--verify".into(), "HEAD".into()],
        Some(cancellation.clone()),
        policy::REGISTER_REPOSITORY,
        "inspect_repository",
        "Inspecting repository history…",
    )
    .await;
    if head.is_err() {
        git_command(
            operations,
            operation_id,
            Some(path),
            vec!["add".into(), "-A".into()],
            Some(cancellation.clone()),
            policy::REGISTER_REPOSITORY,
            "initialize_repository",
            "Adding repository files…",
        )
        .await?;
        git_command(
            operations,
            operation_id,
            Some(path),
            vec![
                "-c".into(),
                "user.name=Exec".into(),
                "-c".into(),
                "user.email=exec@localhost".into(),
                "commit".into(),
                "--allow-empty".into(),
                "-m".into(),
                "Initialize repository".into(),
            ],
            Some(cancellation.clone()),
            policy::REGISTER_REPOSITORY,
            "initialize_repository",
            "Creating the initial commit…",
        )
        .await?;
    }

    let branch = git_command(
        operations,
        operation_id,
        Some(path),
        vec![
            "symbolic-ref".into(),
            "--quiet".into(),
            "--short".into(),
            "HEAD".into(),
        ],
        Some(cancellation.clone()),
        policy::REGISTER_REPOSITORY,
        "inspect_repository",
        "Reading the current branch…",
    )
    .await;
    match branch {
        Ok(output) if !output.stdout.trim().is_empty() => Ok(output.stdout.trim().to_string()),
        _ => {
            git_command(
                operations,
                operation_id,
                Some(path),
                vec!["branch".into(), "-f".into(), "main".into(), "HEAD".into()],
                Some(cancellation),
                policy::REGISTER_REPOSITORY,
                "initialize_repository",
                "Creating the main branch…",
            )
            .await?;
            Ok("main".into())
        }
    }
}
