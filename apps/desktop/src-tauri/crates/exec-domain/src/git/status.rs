use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::path::Path;

use crate::reliability::ServiceError;

use super::*;

pub fn parse_numstat(value: &str) -> HashMap<String, (u64, u64)> {
    let mut counts = HashMap::new();
    let mut records = value.split_terminator('\0');
    while let Some(record) = records.next() {
        let mut fields = record.splitn(3, '\t');
        let additions = fields
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        let deletions = fields
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        let Some(path) = fields.next() else {
            continue;
        };
        if path.is_empty() {
            // `--numstat -z` encodes a rename as one empty-path count record
            // followed by the source and destination paths. Status rows use the
            // destination identity, so the counts must use it too.
            let _source = records.next();
            if let Some(destination) = records.next() {
                counts.insert(destination.to_string(), (additions, deletions));
            }
        } else {
            counts.insert(path.to_string(), (additions, deletions));
        }
    }
    counts
}

pub fn parse_status(porcelain: &str, counts: &HashMap<String, (u64, u64)>) -> Vec<ChangeEntry> {
    let mut changes = Vec::new();
    let mut records = porcelain.split_terminator('\0');
    while let Some(record) = records.next() {
        if record.len() < 4 || !record.is_char_boundary(3) {
            continue;
        }
        let code = &record[..2];
        let path = record[3..].to_string();
        let previous_path = if code.contains('R') || code.contains('C') {
            // Porcelain `-z` puts the destination in this record and the source
            // in the following record, with no quoting or arrow syntax.
            records.next().map(str::to_string)
        } else {
            None
        };
        let status = if code == "??" || code.contains('U') {
            'U'
        } else if code.contains('R') {
            'R'
        } else if code.contains('A') {
            'A'
        } else if code.contains('D') {
            'D'
        } else {
            'M'
        };
        let (additions, deletions) = counts.get(&path).copied().unwrap_or((0, 0));
        changes.push(ChangeEntry {
            path,
            previous_path,
            status,
            additions,
            deletions,
        });
    }
    changes.sort_by(|left, right| left.path.cmp(&right.path));
    changes
}

pub async fn git_status_at(worktree: &Path) -> Result<Vec<ChangeEntry>, ServiceError> {
    let porcelain = git_raw(
        worktree,
        &[
            "-c",
            "core.quotepath=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ],
    )
    .await?;
    let head_exists = match git_output(
        worktree,
        ["rev-parse", "--verify", "HEAD"]
            .into_iter()
            .map(OsString::from)
            .collect(),
    )
    .await
    {
        Ok(_) => true,
        Err(failure) if missing_object(&failure) => false,
        Err(failure) => return Err(*failure.error),
    };
    let numstat = if head_exists {
        git_raw(worktree, &["diff", "--numstat", "-z", "HEAD", "--"]).await?
    } else {
        // An unborn repository has no HEAD tree. `--cached` compares the index
        // with Git's empty tree, while untracked files are counted below.
        git_raw(worktree, &["diff", "--cached", "--numstat", "-z", "--"]).await?
    };
    let mut changes = parse_status(&porcelain, &parse_numstat(&numstat));

    // Git numstat omits untracked content. Count lines off the async runtime and
    // cap the read; T8 replaces this with metadata-first file APIs.
    for change in &mut changes {
        if change.status != 'U' {
            continue;
        }
        let path = worktree.join(&change.path);
        change.additions = tokio::task::spawn_blocking(move || {
            std::fs::metadata(&path)
                .ok()
                .filter(|metadata| metadata.len() <= 25 * 1024 * 1024)
                .and_then(|_| std::fs::read_to_string(path).ok())
                .map(|content| content.lines().count() as u64)
                .unwrap_or(0)
        })
        .await
        .unwrap_or(0);
    }
    Ok(changes)
}

pub async fn git_review_at(
    worktree: &Path,
    base_branch: &str,
) -> Result<Vec<ChangeEntry>, ServiceError> {
    let merge_base = git(worktree, &["merge-base", "HEAD", base_branch]).await?;
    let names = git(worktree, &["diff", "--name-status", &merge_base, "--"]).await?;
    let numstat = git_raw(worktree, &["diff", "--numstat", "-z", &merge_base, "--"]).await?;
    let counts = parse_numstat(&numstat);
    let mut by_path = BTreeMap::new();
    for line in names.lines() {
        let fields = line.split('\t').collect::<Vec<_>>();
        let code = fields.first().copied().unwrap_or("M");
        let path = fields.last().copied().unwrap_or("").to_string();
        if path.is_empty() {
            continue;
        }
        let status = match code.chars().next().unwrap_or('M') {
            'A' => 'A',
            'D' => 'D',
            'R' => 'R',
            _ => 'M',
        };
        let previous_path = (status == 'R')
            .then(|| fields.get(1).copied().map(str::to_string))
            .flatten();
        let (additions, deletions) = counts.get(&path).copied().unwrap_or((0, 0));
        by_path.insert(
            path.clone(),
            ChangeEntry {
                path,
                previous_path,
                status,
                additions,
                deletions,
            },
        );
    }
    for change in git_status_at(worktree).await? {
        by_path.entry(change.path.clone()).or_insert(change);
    }
    Ok(by_path.into_values().collect())
}
