use std::path::Path;

use crate::reliability::ServiceError;

use super::status::parse_numstat;
use super::workspace_process::{budget, invalid_input, io, run};
use super::workspace_repository::{folder_snapshot, inspect_root, WorkspaceRoot};
use super::workspace_revision::revision_at;
use super::workspace_types::*;

pub async fn workspace_snapshot(root: &Path) -> Result<WorkspaceSnapshot, ServiceError> {
    budget(snapshot_inner(root)).await
}

async fn snapshot_inner(root: &Path) -> Result<WorkspaceSnapshot, ServiceError> {
    let root = match inspect_root(root).await? {
        WorkspaceRoot::Repository(root) => root,
        WorkspaceRoot::Folder(root) => return folder_snapshot(&root).await,
    };
    let (status, staged, unstaged, branches, stashes, remotes) = tokio::try_join!(
        status_text(&root),
        run(
            &root,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--cached",
                "--numstat",
                "-z"
            ]
        ),
        run(
            &root,
            &[
                "diff-files",
                "--no-ext-diff",
                "--no-textconv",
                "--numstat",
                "-z"
            ]
        ),
        run(
            &root,
            &[
                "for-each-ref",
                "--sort=refname",
                "--format=%(refname)%00%(HEAD)",
                "refs/heads/",
                "refs/remotes/"
            ]
        ),
        run(&root, &["stash", "list", "-z", "--format=%gd%x00%gs%x00%H"]),
        run(&root, &["remote"]),
    )?;
    let mut snapshot = parse_snapshot(&status, &staged, &unstaged)?;
    snapshot.has_remote = !remotes.trim().is_empty();
    snapshot.branches = parse_branches(&branches);
    snapshot.stashes = parse_stashes(&stashes);
    let (operation, revision, commits) = tokio::try_join!(
        operation_at(&root),
        revision_at(&root, &status, &snapshot.files),
        async {
            if snapshot.head.is_some() {
                run(
                    &root,
                    &["log", "-50", "-z", "--format=%H%x00%s%x00%an%x00%aI"],
                )
                .await
            } else {
                Ok(String::new())
            }
        },
    )?;
    if status_text(&root).await? != status {
        return Err(changed());
    }
    snapshot.operation = operation;
    snapshot.revision = revision;
    snapshot.commits = commits
        .split_terminator('\0')
        .collect::<Vec<_>>()
        .as_chunks::<4>()
        .0
        .iter()
        .map(|fields| WorkspaceCommit {
            oid: fields[0].to_owned(),
            subject: fields[1].to_owned(),
            author: fields[2].to_owned(),
            date: fields[3].to_owned(),
        })
        .collect();
    Ok(snapshot)
}

pub(super) async fn status_text(root: &Path) -> Result<String, ServiceError> {
    run(
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=all",
        ],
    )
    .await
}

pub(super) async fn current_revision(root: &Path) -> Result<String, ServiceError> {
    let status = status_text(root).await?;
    let files = parse_snapshot(&status, "", "")?.files;
    revision_at(root, &status, &files).await
}

pub(super) async fn files_at(root: &Path) -> Result<Vec<WorkspaceFile>, ServiceError> {
    Ok(parse_snapshot(&status_text(root).await?, "", "")?.files)
}

pub(super) fn changed() -> ServiceError {
    ServiceError::new(
        "repository_changed",
        "The repository changed. Refresh source control and try again.",
        true,
    )
}

pub(super) async fn operation_at(root: &Path) -> Result<Option<String>, ServiceError> {
    let dir = run(root, &["rev-parse", "--absolute-git-dir"]).await?;
    let dir = Path::new(dir.trim_end_matches(['\n', '\r']));
    for (entry, operation) in [
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
    ] {
        if io(tokio::fs::try_exists(dir.join(entry)))
            .await
            .map_err(|_| changed())?
        {
            return Ok(Some(operation.to_owned()));
        }
    }
    Ok(None)
}

fn parse_snapshot(
    status: &str,
    staged: &str,
    unstaged: &str,
) -> Result<WorkspaceSnapshot, ServiceError> {
    let mut counts = parse_numstat(staged);
    for (path, (add, del)) in parse_numstat(unstaged) {
        let entry = counts.entry(path).or_default();
        entry.0 = entry.0.saturating_add(add);
        entry.1 = entry.1.saturating_add(del);
    }
    let mut snapshot = WorkspaceSnapshot {
        is_repository: true,
        has_remote: false,
        revision: String::new(),
        branch: None,
        head: None,
        upstream: None,
        ahead: 0,
        behind: 0,
        files: Vec::new(),
        branches: Vec::new(),
        commits: Vec::new(),
        stashes: Vec::new(),
        operation: None,
    };
    let mut records = status.split_terminator('\0');
    while let Some(record) = records.next() {
        if let Some(value) = record.strip_prefix("# branch.oid ") {
            snapshot.head = (value != "(initial)").then(|| value.to_owned());
        } else if let Some(value) = record.strip_prefix("# branch.head ") {
            snapshot.branch = (value != "(detached)").then(|| value.to_owned());
        } else if let Some(value) = record.strip_prefix("# branch.upstream ") {
            snapshot.upstream = Some(value.to_owned());
        } else if let Some(value) = record.strip_prefix("# branch.ab ") {
            let mut parts = value.split(' ');
            snapshot.ahead = parts
                .next()
                .and_then(|v| v.strip_prefix('+'))
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            snapshot.behind = parts
                .next()
                .and_then(|v| v.strip_prefix('-'))
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
        } else if let Some(stripped) = record.strip_prefix("? ") {
            snapshot.files.push(WorkspaceFile {
                path: stripped.to_owned(),
                previous_path: None,
                index_status: "?".into(),
                worktree_status: "?".into(),
                additions: 0,
                deletions: 0,
            });
        } else if let Some(kind) = record
            .chars()
            .next()
            .filter(|c| matches!(c, '1' | '2' | 'u'))
        {
            let fields = record
                .splitn(
                    if kind == '1' {
                        9
                    } else if kind == '2' {
                        10
                    } else {
                        11
                    },
                    ' ',
                )
                .collect::<Vec<_>>();
            let code = fields
                .get(1)
                .filter(|v| v.len() == 2 && v.is_ascii())
                .ok_or_else(|| invalid_input("Git returned an unreadable file status."))?;
            let path = fields.last().unwrap_or(&"").to_string();
            let previous_path = (kind == '2')
                .then(|| records.next().map(str::to_owned))
                .flatten();
            let (additions, deletions) = counts.get(&path).copied().unwrap_or((0, 0));
            snapshot.files.push(WorkspaceFile {
                path,
                previous_path,
                index_status: code[..1].replace('.', " "),
                worktree_status: code[1..].replace('.', " "),
                additions,
                deletions,
            });
        }
        if snapshot.files.len() > 10_000 {
            return Err(invalid_input(
                "This repository has too many changed files. Narrow the changes before continuing.",
            ));
        }
    }
    snapshot.files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(snapshot)
}

fn parse_branches(raw: &str) -> Vec<WorkspaceBranch> {
    raw.lines()
        .filter_map(|line| {
            let (reference, current) = line.split_once('\0')?;
            let (name, remote) = reference
                .strip_prefix("refs/heads/")
                .map(|v| (v, false))
                .or_else(|| reference.strip_prefix("refs/remotes/").map(|v| (v, true)))?;
            (!name.ends_with("/HEAD")).then(|| WorkspaceBranch {
                name: name.to_owned(),
                current: current == "*",
                remote,
            })
        })
        .collect()
}

fn parse_stashes(raw: &str) -> Vec<WorkspaceStash> {
    raw.split_terminator('\0')
        .collect::<Vec<_>>()
        .as_chunks::<3>()
        .0
        .iter()
        .map(|v| WorkspaceStash {
            reference: v[0].to_owned(),
            subject: v[1].to_owned(),
        })
        .collect()
}
