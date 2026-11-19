use std::path::Path;

use crate::reliability::ServiceError;

use super::workspace_actions::validate_path;
use super::workspace_history_types::*;
use super::workspace_process::{budget, checked_output, invalid_input, output, root_path, run};
use super::workspace_status::changed;

pub async fn workspace_history(
    root: &Path,
    request: &WorkspaceHistoryRequest,
) -> Result<WorkspaceHistoryPage, ServiceError> {
    budget(history_inner(root, request)).await
}

async fn history_inner(
    root: &Path,
    request: &WorkspaceHistoryRequest,
) -> Result<WorkspaceHistoryPage, ServiceError> {
    if request.skip > 10_000 || !(1..=100).contains(&request.limit) {
        return Err(invalid_input(
            "Choose a history page of 1 to 100 commits within the first 10,000 commits.",
        ));
    }
    let root = root_path(root).await?;
    let head = head_at(&root).await?;
    if let Some(expected) = &request.expected_head {
        validate_oid(expected)?;
        if Some(expected) != head.as_ref() {
            return Err(changed());
        }
    }
    if head.is_none() && !request.all_refs {
        return Ok(WorkspaceHistoryPage {
            commits: Vec::new(),
            has_more: false,
            head,
        });
    }
    let skip = format!("--skip={}", request.skip);
    let limit = format!("--max-count={}", request.limit + 1);
    let revision = if request.all_refs {
        "--all"
    } else {
        head.as_deref().unwrap_or("HEAD")
    };
    let raw = run(
        &root,
        &[
            "log",
            "--topo-order",
            "--format=%H%x00%P%x00%s%x00%an%x00%aI",
            "-z",
            &skip,
            &limit,
            revision,
            "--",
        ],
    )
    .await?;
    let mut commits = raw
        .split_terminator('\0')
        .collect::<Vec<_>>()
        .as_chunks::<5>()
        .0
        .iter()
        .map(|row| WorkspaceHistoryCommit {
            oid: row[0].to_owned(),
            parents: row[1].split_whitespace().map(str::to_owned).collect(),
            subject: row[2].to_owned(),
            author: row[3].to_owned(),
            date: row[4].to_owned(),
        })
        .collect::<Vec<_>>();
    let has_more = commits.len() > request.limit as usize
        && request.skip.saturating_add(request.limit) <= 10_000;
    commits.truncate(request.limit as usize);
    if head_at(&root).await? != head {
        return Err(changed());
    }
    Ok(WorkspaceHistoryPage {
        commits,
        has_more,
        head,
    })
}

pub async fn workspace_commit_diff(
    root: &Path,
    request: &WorkspaceCommitDiffRequest,
) -> Result<String, ServiceError> {
    budget(async {
        validate_oid(&request.oid)?;
        if let Some(path) = &request.path {
            validate_path(path)?;
        }
        let root = root_path(root).await?;
        let oid = resolve_commit(&root, &request.oid).await?;
        let base = if let Some(base) = &request.base_oid {
            validate_oid(base)?;
            Some(resolve_commit(&root, base).await?)
        } else {
            None
        };
        let mut args = vec![
            if base.is_some() { "diff" } else { "show" },
            "--no-color",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames",
        ];
        if let Some(base) = &base {
            args.push(base);
        } else {
            args.extend(["--format=", "--diff-merges=first-parent"]);
        }
        args.extend([&oid, "--"]);
        if let Some(path) = &request.path {
            args.push(path);
        }
        run(&root, &args).await
    })
    .await
}

pub(super) async fn head_at(root: &Path) -> Result<Option<String>, ServiceError> {
    match output(root, &["rev-parse", "--verify", "--quiet", "HEAD"]).await {
        Ok(result) => checked_output(result).map(|value| Some(value.trim().to_owned())),
        Err(failure) if failure.output.as_ref().and_then(|out| out.exit_code) == Some(1) => {
            Ok(None)
        }
        Err(failure) => Err(*failure.error),
    }
}

pub(super) fn validate_oid(value: &str) -> Result<(), ServiceError> {
    if !matches!(value.len(), 40 | 64) || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(invalid_input(
            "Choose a complete commit identifier from history.",
        ));
    }
    Ok(())
}

pub(super) async fn resolve_commit(root: &Path, reference: &str) -> Result<String, ServiceError> {
    if reference.len() > 1_024 || reference.contains('\0') {
        return Err(invalid_input("Choose a valid branch or commit."));
    }
    super::safe_git_ref(reference)?;
    let value = run(
        root,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{reference}^{{commit}}"),
        ],
    )
    .await?;
    let oid = value.trim().to_owned();
    validate_oid(&oid)?;
    Ok(oid)
}
