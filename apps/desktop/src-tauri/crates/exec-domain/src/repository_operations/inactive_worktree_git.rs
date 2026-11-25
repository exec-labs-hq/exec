//! Read-only Git admission for unattended worktree archiving.

use super::*;
use tokio::io::AsyncReadExt;

// Include enough index entries for ordinary monorepos while bounding every read.
const MAX_GIT_OUTPUT: usize = 4 * 1024 * 1024;

pub(super) async fn clean_checkpoint_commit(
    operations: &Arc<dyn Operations>,
    operation_id: &str,
    repository: &Repository,
    thread: &Thread,
    expected_path: &Path,
    cancellation: &OperationCancellation,
) -> Result<String, ServiceError> {
    let repo = Path::new(&repository.path);
    let worktree = Path::new(&thread.worktree_path);
    if thread.kind != ThreadKind::Repository
        || thread.repository_id.as_deref() != Some(repository.id.as_str())
        || worktree != expected_path
        || worktree == repo
        || thread.branch.is_empty()
        || thread.branch == repository.base_branch
        || [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_COMMON_DIR",
            "GIT_INDEX_FILE",
        ]
        .into_iter()
        .any(|name| env::var_os(name).is_some())
    {
        return Err(ineligible());
    }
    require_canonical_directory(repo).await?;
    require_canonical_directory(worktree).await?;
    if !tokio::fs::symlink_metadata(worktree.join(".git"))
        .await
        .is_ok_and(|metadata| metadata.is_file())
    {
        return Err(ineligible());
    }

    let check = GitCheck {
        operations,
        operation_id,
        cancellation,
    };
    let branch = format!("refs/heads/{}", thread.branch);
    let listing = check
        .read(repo, ["worktree", "list", "--porcelain", "-z"])
        .await?;
    let listed_head = registered_head(&listing, worktree, &branch).ok_or_else(ineligible)?;

    let project = check
        .read(
            repo,
            [
                "rev-parse",
                "--path-format=absolute",
                "--show-toplevel",
                "--git-common-dir",
            ],
        )
        .await?;
    let [project_root, common_dir] = output_lines(&project).ok_or_else(ineligible)?;
    let common_dir = Path::new(common_dir);
    if Path::new(project_root) != repo {
        return Err(ineligible());
    }
    require_canonical_directory(common_dir).await?;

    let checkout = check
        .read(
            worktree,
            [
                "rev-parse",
                "--path-format=absolute",
                "--show-toplevel",
                "--git-common-dir",
                "--absolute-git-dir",
                "HEAD",
                "--symbolic-full-name",
                "HEAD",
            ],
        )
        .await?;
    let [checkout_root, checkout_common, git_dir, head, checkout_branch] =
        output_lines(&checkout).ok_or_else(ineligible)?;
    let git_dir = Path::new(git_dir);
    if Path::new(checkout_root) != worktree
        || Path::new(checkout_common) != common_dir
        || git_dir.parent() != Some(common_dir.join("worktrees").as_path())
        || head != listed_head
        || checkout_branch != branch
    {
        return Err(ineligible());
    }
    require_canonical_directory(git_dir).await?;
    require_registered_git_file(git_dir, worktree).await?;

    // Git status can hide assume-unchanged and skip-worktree paths. Gitlinks
    // also make even a clean checkout ineligible for unattended removal.
    let index = check
        .read(worktree, ["ls-files", "-v", "--stage", "-z"])
        .await?;
    if !ordinary_index(&index) {
        return Err(ineligible());
    }
    let status = check
        .read(
            worktree,
            [
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.untrackedCache=false",
                "-c",
                "core.filemode=true",
                "status",
                "--porcelain=v1",
                "-z",
                "--untracked-files=all",
                "--ignored=matching",
                "--ignore-submodules=none",
            ],
        )
        .await?;
    if !status.is_empty() {
        return Err(ineligible());
    }
    Ok(head.to_owned())
}

struct GitCheck<'a> {
    operations: &'a Arc<dyn Operations>,
    operation_id: &'a str,
    cancellation: &'a OperationCancellation,
}

impl GitCheck<'_> {
    async fn read<const N: usize>(
        &self,
        cwd: &Path,
        args: [&str; N],
    ) -> Result<String, ServiceError> {
        let spec = ProcessSpec::new("git", policy::FINITE_GIT)
            .cwd(cwd)
            .args(std::iter::once("--no-optional-locks").chain(args))
            .env("GIT_TERMINAL_PROMPT", "0")
            .output_limit_bytes(MAX_GIT_OUTPUT)
            .on_progress(progress_callback(
                self.operations.clone(),
                self.operation_id.to_owned(),
                "checking_inactive_worktree",
                "Checking work tree files…",
            ));
        let output = process::run(spec, Some(self.cancellation.clone()))
            .await
            .map_err(|failure| {
                if failure.kind == ProcessFailureKind::Cancelled {
                    *failure.error
                } else {
                    ineligible()
                }
            })?;
        // A successful exit with a warning can still indicate an unreadable
        // directory, so uncertain output never establishes a clean checkout.
        if output.stdout_truncated || output.stderr_truncated || !output.stderr.is_empty() {
            return Err(ineligible());
        }
        Ok(output.stdout)
    }
}

async fn require_registered_git_file(git_dir: &Path, worktree: &Path) -> Result<(), ServiceError> {
    let path = git_dir.join("gitdir");
    if !tokio::fs::symlink_metadata(&path)
        .await
        .is_ok_and(|metadata| metadata.is_file())
    {
        return Err(ineligible());
    }
    let mut contents = String::new();
    let mut options = tokio::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let file = options.open(path).await.map_err(|_| ineligible())?;
    if !file
        .metadata()
        .await
        .is_ok_and(|metadata| metadata.is_file())
    {
        return Err(ineligible());
    }
    file.take(4096)
        .read_to_string(&mut contents)
        .await
        .map_err(|_| ineligible())?;
    let [git_file] = output_lines(&contents).ok_or_else(ineligible)?;
    if contents.len() == 4096 || Path::new(git_file) != worktree.join(".git") {
        return Err(ineligible());
    }
    Ok(())
}

async fn require_canonical_directory(path: &Path) -> Result<(), ServiceError> {
    if !path.is_absolute()
        || !tokio::fs::canonicalize(path)
            .await
            .is_ok_and(|canonical| canonical == path)
        || !tokio::fs::symlink_metadata(path)
            .await
            .is_ok_and(|metadata| metadata.is_dir())
    {
        return Err(ineligible());
    }
    Ok(())
}

fn output_lines<const N: usize>(output: &str) -> Option<[&str; N]> {
    let mut lines = output.lines();
    let parsed = std::array::from_fn(|_| lines.next().unwrap_or_default());
    (lines.next().is_none()
        && parsed
            .iter()
            .all(|line| !line.is_empty() && !line.contains('\u{fffd}')))
    .then_some(parsed)
}

fn registered_head<'a>(listing: &'a str, worktree: &Path, branch: &str) -> Option<&'a str> {
    let mut eligible = None;
    for (position, record) in listing.strip_suffix("\0\0")?.split("\0\0").enumerate() {
        let mut fields = record.split('\0');
        let path = fields.next()?.strip_prefix("worktree ")?;
        if Path::new(path) != worktree {
            continue;
        }
        if position == 0 || eligible.is_some() || path.contains('\u{fffd}') {
            return None;
        }
        let head = fields.next()?.strip_prefix("HEAD ")?;
        if !valid_oid(head)
            || fields.next()?.strip_prefix("branch ")? != branch
            || fields.next().is_some()
        {
            return None;
        }
        eligible = Some(head);
    }
    eligible
}

fn valid_oid(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn ordinary_index(index: &str) -> bool {
    index.is_empty()
        || index.strip_suffix('\0').is_some_and(|entries| {
            entries.split('\0').all(|entry| {
                let Some((flags, path)) = entry.split_once('\t') else {
                    return false;
                };
                let mut fields = flags.split(' ');
                !path.is_empty()
                    && fields.next() == Some("H")
                    && matches!(fields.next(), Some("100644" | "100755" | "120000"))
                    && fields.next().is_some_and(valid_oid)
                    && fields.next() == Some("0")
                    && fields.next().is_none()
            })
        })
}

fn ineligible() -> ServiceError {
    safe_error(
        "inactive_worktree_ineligible",
        "This work tree could not be verified for automatic archiving.",
        false,
    )
}

#[cfg(test)]
#[path = "inactive_worktree_git_tests.rs"]
mod tests;
