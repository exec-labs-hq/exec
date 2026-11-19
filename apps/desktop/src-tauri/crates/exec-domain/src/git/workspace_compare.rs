use std::path::Path;

use crate::reliability::ServiceError;

use super::status::parse_numstat;
use super::workspace_history::resolve_commit;
use super::workspace_history_types::{WorkspaceCompareRequest, WorkspaceComparison};
use super::workspace_process::{budget, invalid_input, root_path, run};
use super::ChangeEntry;

pub async fn workspace_compare(
    root: &Path,
    request: &WorkspaceCompareRequest,
) -> Result<WorkspaceComparison, ServiceError> {
    budget(async {
        let root = root_path(root).await?;
        let (base_oid, head_oid) = tokio::try_join!(
            resolve_commit(&root, &request.base),
            resolve_commit(&root, "HEAD")
        )?;
        let merge_base = run(&root, &["merge-base", &base_oid, &head_oid])
            .await?
            .trim()
            .to_owned();
        let names_args = [
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames",
            "--name-status",
            "-z",
            &merge_base,
            &head_oid,
            "--",
        ];
        let counts_args = [
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames",
            "--numstat",
            "-z",
            &merge_base,
            &head_oid,
            "--",
        ];
        let (names, counts) = tokio::try_join!(run(&root, &names_args), run(&root, &counts_args))?;
        let counts = parse_numstat(&counts);
        let mut records = names.split_terminator('\0');
        let mut files = Vec::new();
        while let Some(code) = records.next() {
            let status = code
                .chars()
                .next()
                .ok_or_else(|| invalid_input("Git returned an unreadable comparison."))?;
            let first = records
                .next()
                .ok_or_else(|| invalid_input("Git returned an incomplete comparison."))?;
            let (previous_path, path) = if matches!(status, 'R' | 'C') {
                (
                    Some(first.to_owned()),
                    records
                        .next()
                        .ok_or_else(|| invalid_input("Git returned an incomplete rename."))?,
                )
            } else {
                (None, first)
            };
            let (additions, deletions) = counts.get(path).copied().unwrap_or((0, 0));
            files.push(ChangeEntry {
                path: path.to_owned(),
                previous_path,
                status,
                additions,
                deletions,
            });
            if files.len() > 10_000 {
                return Err(invalid_input(
                    "This comparison contains more than 10,000 files. Choose a closer base branch.",
                ));
            }
        }
        Ok(WorkspaceComparison {
            base_oid,
            head_oid,
            merge_base,
            files,
        })
    })
    .await
}
