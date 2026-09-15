use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::operation::policy;
use crate::operation::process::{self, ProcessSpec};
use crate::store::loops::ReclaimableWorkspace;

use super::super::starter::report_ref;

pub enum Reclaimed {
    Removed,
    Keep,
    Failed,
}

pub async fn reclaim(candidate: &ReclaimableWorkspace) -> Reclaimed {
    let worktree = PathBuf::from(&candidate.worktree_path);
    let repository = PathBuf::from(&candidate.repository_path);

    let Some(report_commit) = candidate.report_commit_sha.as_deref() else {
        return Reclaimed::Keep;
    };
    if !worktree.exists() {
        return Reclaimed::Removed;
    }
    match git(
        &worktree,
        vec![
            "status".into(),
            "--porcelain".into(),
            "--ignored=matching".into(),
        ],
    )
    .await
    {
        Ok(output) if output.trim().is_empty() => {}
        Ok(_) => return Reclaimed::Keep,
        Err(_) => return Reclaimed::Failed,
    }
    match git(
        &repository,
        vec![
            "rev-parse".into(),
            "--verify".into(),
            "--quiet".into(),
            format!("{}^{{commit}}", report_ref(&candidate.run_id)).into(),
        ],
    )
    .await
    {
        Ok(pinned) if pinned.trim() == report_commit => {}
        Ok(_) | Err(_) => return Reclaimed::Keep,
    }
    if git(
        &repository,
        vec![
            "worktree".into(),
            "remove".into(),
            worktree.as_os_str().to_owned(),
        ],
    )
    .await
    .is_err()
    {
        return Reclaimed::Failed;
    }
    prune_branch(&repository, candidate, report_commit).await;
    Reclaimed::Removed
}

async fn prune_branch(
    repository: &Path,
    candidate: &ReclaimableWorkspace,
    report_commit: &str,
) -> bool {
    if candidate.branch_name.is_empty() {
        return false;
    }
    let tip = git(
        repository,
        vec![
            "rev-parse".into(),
            "--verify".into(),
            "--quiet".into(),
            format!("refs/heads/{}^{{commit}}", candidate.branch_name).into(),
        ],
    )
    .await;
    match tip {
        Ok(tip) if tip.trim() == report_commit => git(
            repository,
            vec![
                "branch".into(),
                "--delete".into(),
                "--force".into(),
                candidate.branch_name.clone().into(),
            ],
        )
        .await
        .is_ok(),
        _ => false,
    }
}

pub async fn git(directory: &Path, args: Vec<OsString>) -> Result<String, ()> {
    if !directory.exists() {
        return Err(());
    }
    let mut all = vec![OsString::from("-C"), directory.as_os_str().to_owned()];
    all.extend(args);
    let output = process::run(
        ProcessSpec::new("git", policy::WORKTREE)
            .args(all)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "Never")
            .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes"),
        None,
    )
    .await
    .map_err(|_| ())?;
    if output.exit_code == Some(0) {
        Ok(output.stdout)
    } else {
        Err(())
    }
}
