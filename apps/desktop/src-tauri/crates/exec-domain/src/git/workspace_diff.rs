use std::path::Path;

use crate::reliability::ServiceError;

use super::workspace_actions::validate_path;
use super::workspace_process::{budget, checked_output, output, root_path, run};

pub async fn workspace_diff(root: &Path, path: &str, staged: bool) -> Result<String, ServiceError> {
    budget(diff_inner(root, path, staged)).await
}

async fn diff_inner(root: &Path, path: &str, staged: bool) -> Result<String, ServiceError> {
    validate_path(path)?;
    let root = root_path(root).await?;
    let mut args = vec![
        if staged { "diff" } else { "diff-files" },
        "--no-color",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--no-ext-diff",
        "--no-textconv",
        "--find-renames",
    ];
    if staged {
        args.push("--cached");
    } else {
        args.push("-p");
        let untracked = run(
            &root,
            &[
                "ls-files",
                "--others",
                "--exclude-standard",
                "-z",
                "--",
                path,
            ],
        )
        .await?;
        if untracked.split_terminator('\0').any(|entry| entry == path) {
            // Exit 1 means the comparison contains changes, not a process error.
            return match output(
                &root,
                &[
                    "diff",
                    "--no-color",
                    "--src-prefix=a/",
                    "--dst-prefix=b/",
                    "--no-index",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--",
                    "/dev/null",
                    path,
                ],
            )
            .await
            {
                Ok(output) => checked_output(output),
                Err(failure) => match failure.output {
                    Some(output) if output.exit_code == Some(1) => checked_output(output),
                    _ => Err(*failure.error),
                },
            };
        }
    }
    args.extend(["--", path]);
    run(&root, &args).await
}
