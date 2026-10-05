use super::*;

pub(super) async fn remove_refs(
    operations: &Arc<dyn Operations>,
    id: &str,
    store: &Store,
    user: &str,
    repository: &Repository,
    thread: &Thread,
) -> Result<(), ServiceError> {
    let Some(commit) = thread.archive_commit.as_deref() else {
        return Ok(());
    };
    match std::fs::metadata(&repository.path) {
        Ok(metadata) if metadata.is_dir() => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        _ => return Err(io_error("The project folder could not be checked.")),
    }
    if !matches!(commit.len(), 40 | 64) || !commit.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(db_error());
    }
    let mut refs = vec![format!("refs/exec-archive-heads/{}", thread.id)];
    if thread.branch != repository.base_branch
        && store
            .archive_branch_is_exclusive(user, thread)
            .map_err(|_| db_error())?
    {
        let worktrees = git_command(
            operations,
            id,
            Some(Path::new(&repository.path)),
            vec!["worktree".into(), "list".into(), "--porcelain".into()],
            None,
            policy::FINITE_GIT,
            "checking_archive",
            "Checking archived files...",
        )
        .await
        .map_err(|_| io_error("The saved work tree could not be checked."))?;
        let branch = format!("refs/heads/{}", thread.branch);
        if worktrees
            .stdout
            .lines()
            .any(|line| line == format!("branch {branch}"))
        {
            return Err(io_error(
                "This work tree's branch is still in use. Close it before deleting the archive.",
            ));
        }
        refs.push(branch);
    }
    // Preflight every ref, then compare-and-delete preserves later changes. Git
    // objects remain shared with the project and are never globally pruned.
    let mut removable = Vec::new();
    for reference in refs {
        let current = git_command(
            operations,
            id,
            Some(Path::new(&repository.path)),
            vec![
                "rev-parse".into(),
                "--verify".into(),
                "--quiet".into(),
                reference.clone().into(),
            ],
            None,
            policy::FINITE_GIT,
            "checking_archive",
            "Checking saved changes...",
        )
        .await;
        match current {
            Ok(value) if value.stdout.trim() == commit => removable.push(reference),
            Ok(_) => {
                return Err(io_error(
                    "Saved changes changed after archiving. They could not be safely deleted.",
                ))
            }
            Err(error)
                if error.kind == ProcessFailureKind::Exit
                    && error.output.as_ref().and_then(|value| value.exit_code) == Some(1) => {}
            Err(_) => return Err(io_error("The saved changes could not be checked.")),
        }
    }
    for reference in removable {
        git_command(
            operations,
            id,
            Some(Path::new(&repository.path)),
            vec![
                "update-ref".into(),
                "-d".into(),
                reference.into(),
                commit.into(),
            ],
            None,
            policy::FINITE_GIT,
            "deleting_archive",
            "Deleting saved changes...",
        )
        .await
        .map_err(|_| io_error("The saved changes could not be deleted."))?;
    }
    Ok(())
}
