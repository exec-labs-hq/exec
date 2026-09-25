use std::ffi::OsString;
use std::fs;
use std::path::Path;

pub(super) async fn move_worktree(repository: &str, from: &Path, to: &Path) -> Result<(), String> {
    let spec =
        crate::operation::process::ProcessSpec::new("git", crate::operation::policy::WORKTREE)
            .args([
                "-C".into(),
                repository.into(),
                "worktree".into(),
                "move".into(),
                from.as_os_str().to_owned(),
                to.as_os_str().to_owned(),
            ])
            .output_limit_bytes(32 * 1024);
    crate::operation::process::run(spec, None)
        .await
        .map(|_| ())
        .map_err(|_| "git could not relocate a managed worktree".to_string())
}

pub(super) async fn remove_worktree(
    repository: &str,
    candidate: &Path,
    managed_root: &Path,
) -> Result<(), String> {
    if !candidate.starts_with(managed_root) || candidate == managed_root {
        return Err("managed worktree path escaped its root".into());
    }
    if fs::symlink_metadata(candidate).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
        return Err("managed worktree path is a symbolic link".into());
    }
    let removal =
        crate::operation::process::ProcessSpec::new("git", crate::operation::policy::WORKTREE)
            .args([
                OsString::from("-C"),
                OsString::from(repository),
                OsString::from("worktree"),
                OsString::from("remove"),
                OsString::from("--force"),
                candidate.as_os_str().to_owned(),
            ])
            .output_limit_bytes(32 * 1024);
    if crate::operation::process::run(removal, None).await.is_err() && candidate.exists() {
        tokio::fs::remove_dir_all(candidate)
            .await
            .map_err(|error| error.to_string())?;
    }
    let prune =
        crate::operation::process::ProcessSpec::new("git", crate::operation::policy::WORKTREE)
            .args([
                OsString::from("-C"),
                OsString::from(repository),
                OsString::from("worktree"),
                OsString::from("prune"),
                OsString::from("--expire"),
                OsString::from("now"),
            ])
            .output_limit_bytes(32 * 1024);
    crate::operation::process::run(prune, None)
        .await
        .map(|_| ())
        .map_err(|_| "git could not prune managed worktree metadata".to_string())
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use super::*;

    fn git(repository: &Path, arguments: &[&str]) {
        let status = Command::new("git")
            .arg("-C")
            .arg(repository)
            .args(arguments)
            .status()
            .unwrap();
        assert!(status.success(), "git command failed: {arguments:?}");
    }

    #[tokio::test]
    async fn managed_worktree_removal_prunes_git_registration() {
        let root = std::env::temp_dir().join(format!("exec-reconcile-{}", uuid::Uuid::new_v4()));
        let repository = root.join("repository");
        let managed_root = root.join("worktrees");
        let worktree = managed_root.join("repository-id").join("thread-id");
        fs::create_dir_all(&repository).unwrap();
        git(&repository, &["init", "-q"]);
        git(&repository, &["config", "user.name", "Exec Test"]);
        git(
            &repository,
            &["config", "user.email", "exec-test@example.invalid"],
        );
        fs::write(repository.join("README.md"), "test\n").unwrap();
        git(&repository, &["add", "README.md"]);
        git(&repository, &["commit", "-q", "-m", "initial"]);
        fs::create_dir_all(worktree.parent().unwrap()).unwrap();
        git(
            &repository,
            &[
                "worktree",
                "add",
                "-q",
                "--detach",
                worktree.to_str().unwrap(),
            ],
        );

        remove_worktree(repository.to_str().unwrap(), &worktree, &managed_root)
            .await
            .unwrap();

        assert!(!worktree.exists());
        let registrations = repository.join(".git/worktrees");
        assert!(
            !registrations.exists() || fs::read_dir(registrations).unwrap().next().is_none(),
            "Git worktree administration must be pruned with the directory"
        );
        fs::remove_dir_all(root).unwrap();
    }
}
