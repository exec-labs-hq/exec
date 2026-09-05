use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

use crate::auth::AuthService;
use crate::fs::ensure_registered_path;
use crate::operation::policy;
use crate::operation::process::{self, ProcessFailure, ProcessSpec};
use crate::reliability::ServiceError;
use crate::store::Store;

const GIT_READ_OUTPUT_LIMIT: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanGitPropagationState {
    NotCommitted,
    CommittedNotShared,
    Shared,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanGitPropagationObservation {
    pub confirmed_blob: String,
    pub observed_head_commit: Option<String>,
    pub committed_here: bool,
    pub shared: bool,
    pub state: PlanGitPropagationState,
}

fn auth_error() -> ServiceError {
    ServiceError::new(
        "authentication_required",
        "Sign in to access repository files.",
        false,
    )
}

fn db_error() -> ServiceError {
    ServiceError::new(
        "unavailable",
        "The local repository database is unavailable.",
        true,
    )
}

fn path_error() -> ServiceError {
    ServiceError::new(
        "permission_denied",
        "The requested path is outside the registered repository.",
        false,
    )
}

async fn registered_root(
    path: String,
    store: Arc<Store>,
    user_id: String,
) -> Result<PathBuf, ServiceError> {
    tauri::async_runtime::spawn_blocking(move || {
        let roots = store.registered_roots(&user_id).map_err(|_| db_error())?;
        ensure_registered_path(Path::new(&path), &roots).map_err(|_| path_error())
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// One supervised Git invocation against a repository or worktree.
///
/// `index` points `GIT_INDEX_FILE` at an Exec-owned temporary index. Passing
/// `None` leaves Git's normal index resolution alone; passing a path is how
/// review capture stages content without ever reading or writing the person's
/// real index. It is a parameter rather than an ambient environment variable so
/// no unrelated Git call can inherit it by accident.
async fn git_spec(
    repo: &Path,
    args: Vec<OsString>,
    index: Option<&Path>,
    policy: policy::OperationPolicy,
    output_limit: usize,
) -> Result<crate::operation::process::ProcessOutput, ProcessFailure> {
    let mut command_args = vec![OsString::from("-C"), repo.as_os_str().to_owned()];
    command_args.extend(args);
    let mut spec = ProcessSpec::new("git", policy)
        .args(command_args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
        .output_limit_bytes(output_limit);
    if let Some(index) = index {
        spec = spec.env("GIT_INDEX_FILE", index.as_os_str().to_owned());
    }
    process::run(spec, None).await
}

async fn git_output(repo: &Path, args: Vec<OsString>) -> Result<String, ProcessFailure> {
    git_spec(repo, args, None, policy::FINITE_GIT, GIT_READ_OUTPUT_LIMIT)
        .await
        .map(|output| output.stdout)
}

async fn git(repo: &Path, args: &[&str]) -> Result<String, ServiceError> {
    git_raw(repo, args)
        .await
        .map(|output| output.trim().to_string())
}

pub(crate) async fn current_head(repo: &Path) -> Result<String, ServiceError> {
    git(repo, &["rev-parse", "HEAD"]).await
}

/// Stable, read-only identity used to prove that a planning session did not
/// change the repository it inspected. `--no-optional-locks` prevents the
/// audit itself from refreshing the index or otherwise changing repository
/// metadata.
pub(crate) async fn repository_fingerprint(repo: &Path) -> Result<String, ServiceError> {
    let head = git_raw(repo, &["--no-optional-locks", "rev-parse", "HEAD"]).await?;
    let status = git_raw(
        repo,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ],
    )
    .await?;
    Ok(format!("{}\0{}", head.trim(), status))
}

pub(crate) async fn planning_base_stamp(
    repo: &Path,
    base_branch: &str,
) -> Result<(String, String, bool), ServiceError> {
    let planned_against_commit = git(repo, &["--no-optional-locks", "rev-parse", "HEAD"]).await?;
    let base_commit = git(repo, &["--no-optional-locks", "rev-parse", base_branch])
        .await
        .unwrap_or_else(|_| planned_against_commit.clone());
    let working_tree_dirty = !git(repo, &["--no-optional-locks", "status", "--porcelain=v1"])
        .await?
        .is_empty();
    Ok((base_commit, planned_against_commit, working_tree_dirty))
}

/// Machine-oriented Git output must not be trimmed because `-z` makes record
/// boundaries explicit and file names may themselves contain whitespace.
async fn git_raw(repo: &Path, args: &[&str]) -> Result<String, ServiceError> {
    git_output(repo, args.iter().map(OsString::from).collect())
        .await
        .map_err(|failure| failure.error)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEntry {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_path: Option<String>,
    pub status: char,
    pub additions: u64,
    pub deletions: u64,
}

fn parse_numstat(value: &str) -> HashMap<String, (u64, u64)> {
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

fn parse_status(porcelain: &str, counts: &HashMap<String, (u64, u64)>) -> Vec<ChangeEntry> {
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

async fn git_status_at(worktree: &Path) -> Result<Vec<ChangeEntry>, ServiceError> {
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
        Err(failure) => return Err(failure.error),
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
        change.additions = tauri::async_runtime::spawn_blocking(move || {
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

async fn git_review_at(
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

// --- AI review input capture -------------------------------------------------
//
// Everything below exists to answer one question exactly: what content is in
// this worktree right now, as a Git object that cannot change afterwards?
//
// The answer is a tree object id. Git already computes deterministic content
// identity, so there is no bespoke digest here and no second manifest that
// could disagree with it. What this module adds is the guarantee that computing
// it never touches the person's own index: every staging step runs against an
// Exec-owned temporary index passed explicitly as `GIT_INDEX_FILE`.

/// Tree listings and patches are far larger than ordinary status output. The
/// ceiling is the review patch budget from the Technical PRD; anything beyond
/// it is refused as an oversized input rather than silently truncated.
const REVIEW_OUTPUT_LIMIT: usize = 32 * 1024 * 1024;

/// Why an input could not be captured.
///
/// Deliberately three cases, not one. "Your comparison branch is unavailable"
/// and "your changes moved while we looked" are different problems with
/// different recovery, and neither is an internal fault.
#[derive(Debug)]
pub(crate) enum ReviewCaptureError {
    /// HEAD or the configured base cannot produce a merge base.
    BaseUnavailable,
    /// Two consecutive captures disagreed, twice. Something is actively writing.
    Unstable,
    /// Git itself refused. Not a review-specific condition.
    Git(ServiceError),
}

impl From<ServiceError> for ReviewCaptureError {
    fn from(error: ServiceError) -> Self {
        Self::Git(error)
    }
}

/// One immutable capture of saved worktree content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CapturedTree {
    pub head_commit: String,
    /// Git's own content identity for the capture. The sole review input id.
    pub tree_oid: String,
    pub merge_base: String,
    /// The temporary index whose `write-tree` produced `tree_oid`.
    ///
    /// Retained rather than discarded because the export reuses it. Exporting
    /// from the same index that produced the accepted tree is what makes the
    /// exported bytes provably the captured bytes; re-staging would open a
    /// window for the worktree to move in between.
    pub index_path: PathBuf,
}

/// Stage the entire worktree into one Exec-owned index and name the result.
///
/// `read-tree HEAD` then `add -A` reproduces Git's own view of "everything
/// saved": tracked modifications, staged and unstaged alike, renames,
/// deletions, and untracked files that are not ignored. Reimplementing those
/// rules would mean maintaining a second, worse copy of `.gitignore`.
async fn stage_worktree_into(
    worktree: &Path,
    index_path: &Path,
) -> Result<String, ReviewCaptureError> {
    // A leftover index from an interrupted attempt would be read as a starting
    // point, so the slate is cleared rather than trusted.
    let _ = std::fs::remove_file(index_path);
    if let Some(parent) = index_path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| {
            ReviewCaptureError::Git(ServiceError::new(
                "unavailable",
                "Exec could not prepare this review.",
                true,
            ))
        })?;
    }
    for args in [
        vec!["read-tree".to_string(), "HEAD".to_string()],
        // `-- .` scopes the pathspec to the worktree root, which is also the
        // process's working directory because of `-C` above.
        vec![
            "add".to_string(),
            "-A".to_string(),
            "--".to_string(),
            ".".to_string(),
        ],
    ] {
        git_spec(
            worktree,
            args.into_iter().map(OsString::from).collect(),
            Some(index_path),
            policy::REVIEW_CAPTURE,
            GIT_READ_OUTPUT_LIMIT,
        )
        .await
        .map_err(|failure| {
            if missing_object(&failure) {
                ReviewCaptureError::BaseUnavailable
            } else {
                ReviewCaptureError::Git(failure.error)
            }
        })?;
    }
    let written = git_spec(
        worktree,
        vec![OsString::from("write-tree")],
        Some(index_path),
        policy::REVIEW_CAPTURE,
        GIT_READ_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    Ok(written.stdout.trim().to_string())
}

/// Capture the worktree's saved content as one stable Git tree object.
///
/// Stability is proven, not assumed: HEAD is read before and after, and the
/// whole staging sequence runs twice into two independent indexes. Only a run
/// where both HEAD reads and both tree ids agree is accepted, because a review
/// that describes a moving target produces comments about lines that no longer
/// exist. One retry absorbs an ordinary save landing mid-capture; a second
/// disagreement means something is writing continuously and the person is told.
pub(crate) async fn capture_saved_tree(
    worktree: &Path,
    base_branch: &str,
    index_directory: &Path,
) -> Result<CapturedTree, ReviewCaptureError> {
    let base_branch = safe_git_ref(base_branch)?;
    for attempt in 0..2u8 {
        let Some(head_before) = rev_parse_optional(worktree, "HEAD".to_string()).await? else {
            // An unborn repository has no history to compare against, so there
            // is no range for a reviewer to read.
            return Err(ReviewCaptureError::BaseUnavailable);
        };
        let merge_base = match git_output(
            worktree,
            vec!["merge-base".into(), "HEAD".into(), base_branch.into()],
        )
        .await
        {
            Ok(value) => value.trim().to_string(),
            Err(_) => return Err(ReviewCaptureError::BaseUnavailable),
        };

        let first_index = index_directory.join(format!("attempt-{attempt}-a"));
        let second_index = index_directory.join(format!("attempt-{attempt}-b"));
        let Some(tree_oid) =
            stable_tree(worktree, &first_index, &second_index, &head_before).await?
        else {
            continue;
        };
        return Ok(CapturedTree {
            head_commit: head_before,
            tree_oid,
            merge_base,
            index_path: first_index,
        });
    }
    Err(ReviewCaptureError::Unstable)
}

/// Stage the worktree twice into two indexes and accept the result only if both
/// passes, and HEAD either side of them, agree.
///
/// This is the whole stability proof, in one place, because both the capture
/// that a review is built on and the staleness check that decides whether that
/// review is still current have to mean exactly the same thing by "the tree
/// saved right now". Returns `None` when the two passes disagree, which is a
/// worktree being written to rather than an error.
///
/// The first index survives on success: the export reads it, and re-staging to
/// produce it again would reopen the window this function exists to close.
async fn stable_tree(
    worktree: &Path,
    first_index: &Path,
    second_index: &Path,
    head_before: &str,
) -> Result<Option<String>, ReviewCaptureError> {
    let first_tree = stage_worktree_into(worktree, first_index).await?;
    let second_tree = stage_worktree_into(worktree, second_index).await?;
    let head_after = rev_parse_optional(worktree, "HEAD".to_string()).await?;
    // The second index has served its only purpose, which was to disagree.
    let _ = std::fs::remove_file(second_index);
    if first_tree == second_tree && head_after.as_deref() == Some(head_before) {
        return Ok(Some(first_tree));
    }
    let _ = std::fs::remove_file(first_index);
    Ok(None)
}

/// Recompute the current tree id, for comparing a stored review against what is
/// saved now.
///
/// Deliberately the same staging algorithm as [`capture_saved_tree`]. Staleness
/// is exactly "these two tree ids differ", and a cheaper approximation here
/// would make a review look current when it is not.
pub(crate) async fn current_saved_tree(
    worktree: &Path,
    index_directory: &Path,
) -> Result<String, ReviewCaptureError> {
    let first_index = index_directory.join("current-a");
    let second_index = index_directory.join("current-b");
    for _ in 0..2u8 {
        let Some(head_before) = rev_parse_optional(worktree, "HEAD".to_string()).await? else {
            return Err(ReviewCaptureError::BaseUnavailable);
        };
        // The same two-pass proof the capture uses. A single pass could name a
        // tree that never existed between two saves, and comparing a review
        // against a tree that was never saved would report it stale - or
        // current - for no reason a person could see.
        if let Some(tree) = stable_tree(worktree, &first_index, &second_index, &head_before).await?
        {
            let _ = std::fs::remove_file(&first_index);
            return Ok(tree);
        }
    }
    let _ = std::fs::remove_file(&first_index);
    let _ = std::fs::remove_file(&second_index);
    Err(ReviewCaptureError::Unstable)
}

/// One entry of a captured tree, as Git reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TreeEntry {
    /// Git's six-digit mode. `120000` is a symbolic link and `160000` is a
    /// submodule; both need handling an ordinary blob does not.
    pub mode: String,
    pub size: u64,
    pub path: String,
}

impl TreeEntry {
    pub fn is_symlink(&self) -> bool {
        self.mode == "120000"
    }
}

fn parse_tree_entries(listing: &str) -> Vec<TreeEntry> {
    listing
        .split_terminator('\0')
        .filter_map(|record| {
            // `<mode> SP <type> SP <oid> SP* <size> TAB <path>`
            let (metadata, path) = record.split_once('\t')?;
            let mut fields = metadata.split_whitespace();
            let mode = fields.next()?.to_string();
            let _kind = fields.next()?;
            let _oid = fields.next()?;
            // Non-blob entries report `-` rather than a byte count.
            let size = fields
                .next()
                .and_then(|value| value.parse().ok())
                .unwrap_or(0);
            Some(TreeEntry {
                mode,
                size,
                path: path.to_string(),
            })
        })
        .collect()
}

/// List every blob in a captured tree with its size.
///
/// Used before exporting anything, so an input that exceeds the review budget
/// is refused without first writing the bytes the budget exists to prevent.
pub(crate) async fn tree_entries(
    worktree: &Path,
    tree_oid: &str,
) -> Result<Vec<TreeEntry>, ReviewCaptureError> {
    let listing = git_spec(
        worktree,
        vec![
            "ls-tree".into(),
            "-r".into(),
            "--long".into(),
            "-z".into(),
            tree_oid.into(),
        ],
        None,
        policy::REVIEW_CAPTURE,
        REVIEW_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    if listing.stdout_truncated {
        return Err(ReviewCaptureError::Git(ServiceError::new(
            "review_input_too_large",
            "These changes are too large for AI review.",
            false,
        )));
    }
    Ok(parse_tree_entries(&listing.stdout))
}

/// What changed between the merge base and the captured tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ReviewRange {
    pub changes: Vec<ChangeEntry>,
    /// Whether any changed entry is a Git submodule.
    ///
    /// A source-only export cannot truthfully provide a submodule's reviewed
    /// content, so admission refuses rather than handing a reviewer an empty
    /// directory and letting it report a deletion that did not happen.
    pub touches_submodule: bool,
}

/// The two source versions for one file in a previously captured review.
///
/// This is intentionally built from the batch's immutable Git objects instead
/// of the live worktree. A finding must always open the exact code its reviewer
/// read, including branch commits that no longer appear in ordinary status.
#[derive(Debug, Clone)]
pub(crate) struct ReviewFileDiff {
    pub change: ChangeEntry,
    pub original: String,
    pub modified: String,
}

/// Parse `git diff --raw -z`, which carries file modes alongside status.
///
/// The raw format is used instead of `--name-status` precisely because of those
/// modes: `160000` is the only reliable way to notice a changed submodule.
fn parse_raw_diff(raw: &str, counts: &HashMap<String, (u64, u64)>) -> ReviewRange {
    let mut changes = Vec::new();
    let mut touches_submodule = false;
    let mut records = raw.split_terminator('\0');
    while let Some(metadata) = records.next() {
        // `:<srcmode> <dstmode> <srcsha> <dstsha> <status>`
        let Some(metadata) = metadata.strip_prefix(':') else {
            continue;
        };
        let fields: Vec<&str> = metadata.split_whitespace().collect();
        let [source_mode, destination_mode, _source_oid, _destination_oid, code] = fields[..]
        else {
            continue;
        };
        let Some(path) = records.next() else {
            break;
        };
        let status = match code.chars().next().unwrap_or('M') {
            'A' => 'A',
            'D' => 'D',
            'R' => 'R',
            'C' => 'R',
            _ => 'M',
        };
        // A rename or copy puts the source in this record and the destination
        // in the next one; the destination is the identity everything else uses.
        let (path, previous_path) = if matches!(code.chars().next(), Some('R') | Some('C')) {
            match records.next() {
                Some(destination) => (destination.to_string(), Some(path.to_string())),
                None => break,
            }
        } else {
            (path.to_string(), None)
        };
        if source_mode == "160000" || destination_mode == "160000" {
            touches_submodule = true;
        }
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
    ReviewRange {
        changes,
        touches_submodule,
    }
}

/// Describe the reviewed range: merge base to captured tree.
///
/// Committed branch work and current saved worktree work are reviewed together,
/// which is what a person means by "review my changes" on a task branch.
pub(crate) async fn review_range(
    worktree: &Path,
    merge_base: &str,
    tree_oid: &str,
) -> Result<ReviewRange, ReviewCaptureError> {
    let raw = git_spec(
        worktree,
        vec![
            "diff".into(),
            "--raw".into(),
            "-z".into(),
            merge_base.into(),
            tree_oid.into(),
        ],
        None,
        policy::REVIEW_CAPTURE,
        REVIEW_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    let numstat = git_spec(
        worktree,
        vec![
            "diff".into(),
            "--numstat".into(),
            "-z".into(),
            merge_base.into(),
            tree_oid.into(),
        ],
        None,
        policy::REVIEW_CAPTURE,
        REVIEW_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    Ok(parse_raw_diff(&raw.stdout, &parse_numstat(&numstat.stdout)))
}

/// Read one file's exact before and after text from a captured review range.
///
/// Callers provide a path obtained from a validated stored comment, but the
/// range lookup remains authoritative: a comment cannot ask Git to read a path
/// that was not part of this batch. `None` is a normal unavailable state for a
/// retained comment whose source object has since been removed.
pub(crate) async fn review_file_diff(
    worktree: &Path,
    merge_base: &str,
    tree_oid: &str,
    comment_path: &str,
) -> Result<Option<ReviewFileDiff>, ReviewCaptureError> {
    let relative = safe_relative_path(comment_path)?;
    let range = review_range(worktree, merge_base, tree_oid).await?;
    let Some(change) = range
        .changes
        .into_iter()
        .find(|change| change.path == relative.to_string_lossy())
    else {
        return Ok(None);
    };

    let original_path = change.previous_path.as_deref().unwrap_or(&change.path);
    let original = if change.status == 'A' {
        Some(String::new())
    } else {
        file_at_spec(worktree, format!("{merge_base}:{original_path}")).await?
    };
    let modified = if change.status == 'D' {
        Some(String::new())
    } else {
        file_at_spec(worktree, format!("{tree_oid}:{}", change.path)).await?
    };
    match (original, modified) {
        (Some(original), Some(modified)) => Ok(Some(ReviewFileDiff {
            change,
            original,
            modified,
        })),
        _ => Ok(None),
    }
}

/// The reviewed range as one binary-safe patch.
///
/// `--binary` keeps the patch textual - binary blobs become base85 literals -
/// so it can be handed to a reviewer as a file without a second encoding step.
/// Truncation is reported rather than silently accepted: half a patch is a
/// review of something that never existed.
pub(crate) async fn review_patch(
    worktree: &Path,
    merge_base: &str,
    tree_oid: &str,
) -> Result<String, ReviewCaptureError> {
    let patch = git_spec(
        worktree,
        vec![
            "-c".into(),
            "core.quotepath=true".into(),
            "diff".into(),
            "--binary".into(),
            "--no-color".into(),
            merge_base.into(),
            tree_oid.into(),
        ],
        None,
        policy::REVIEW_CAPTURE,
        REVIEW_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    if patch.stdout_truncated {
        return Err(ReviewCaptureError::Git(ServiceError::new(
            "review_input_too_large",
            "These changes are too large for AI review.",
            false,
        )));
    }
    Ok(patch.stdout)
}

/// Write the captured tree into a plain directory containing no `.git`.
///
/// `checkout-index` reads the accepted temporary index and writes files only.
/// It creates no repository, no `.git` file, and no worktree registration, so
/// the exported directory has no constructed pointer back to the source.
///
/// This is input separation, not a sandbox. The harness still runs as the
/// signed-in operating-system user and may reach other paths through its
/// ordinary tool access; what it is not *given* is this repository.
pub(crate) async fn export_tree_to_directory(
    worktree: &Path,
    index_path: &Path,
    destination: &Path,
) -> Result<(), ReviewCaptureError> {
    std::fs::create_dir_all(destination).map_err(|_| {
        ReviewCaptureError::Git(ServiceError::new(
            "unavailable",
            "Exec could not prepare this review.",
            true,
        ))
    })?;
    // Git requires the trailing separator: without it the prefix is treated as
    // a filename prefix and every exported file lands beside the directory.
    let mut prefix = destination.as_os_str().to_owned();
    prefix.push(std::path::MAIN_SEPARATOR_STR);
    git_spec(
        worktree,
        vec![
            OsString::from("checkout-index"),
            OsString::from("--all"),
            OsString::from("--force"),
            {
                let mut argument = OsString::from("--prefix=");
                argument.push(&prefix);
                argument
            },
        ],
        Some(index_path),
        policy::REVIEW_CAPTURE,
        GIT_READ_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    Ok(())
}

/// Create or confirm the ref that pins a captured tree for a batch's lifetime.
///
/// Pinning keeps the tree reachable so garbage collection cannot remove the
/// object a running review is describing. Creation is idempotent only when the
/// existing ref already names the same object: the same batch resolving to a
/// different tree means two different submissions are using one identity, which
/// is a conflict rather than something to overwrite.
pub(crate) async fn pin_review_tree(
    worktree: &Path,
    ref_name: &str,
    tree_oid: &str,
) -> Result<(), ReviewCaptureError> {
    if let Some(existing) = rev_parse_optional(worktree, ref_name.to_string()).await? {
        return if existing == tree_oid {
            Ok(())
        } else {
            Err(ReviewCaptureError::Unstable)
        };
    }
    git_spec(
        worktree,
        vec!["update-ref".into(), ref_name.into(), tree_oid.into()],
        None,
        policy::REVIEW_CAPTURE,
        GIT_READ_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    Ok(())
}

/// Resolve one ref to the object it names, or `None` when it does not exist.
///
/// Used by cleanup to learn what a partly prepared batch pinned, so a ref can
/// still be deleted with an expected-object comparison rather than blindly.
pub(crate) async fn resolve_ref(
    worktree: &Path,
    ref_name: &str,
) -> Result<Option<String>, ServiceError> {
    rev_parse_optional(worktree, ref_name.to_string()).await
}

/// Remove a pin, and only a pin this batch owns.
///
/// The expected-object comparison is the whole point. A blind delete would
/// happily remove a ref that something else had since pointed elsewhere, so
/// cleanup states which object it believes it is removing and Git refuses if
/// that is no longer true.
/// Returns whether Git accepted the delete. A caller retires its cleanup
/// record on that answer, so a refusal must not read as success.
pub(crate) async fn unpin_review_tree(worktree: &Path, ref_name: &str, tree_oid: &str) -> bool {
    git_spec(
        worktree,
        vec![
            "update-ref".into(),
            "-d".into(),
            ref_name.into(),
            tree_oid.into(),
        ],
        None,
        policy::REVIEW_CAPTURE,
        GIT_READ_OUTPUT_LIMIT,
    )
    .await
    .is_ok()
}

fn safe_git_ref(value: &str) -> Result<&str, ServiceError> {
    if value.is_empty() || value.starts_with('-') || value.chars().any(char::is_whitespace) {
        return Err(ServiceError::new(
            "invalid_input",
            "The base branch is invalid.",
            false,
        ));
    }
    Ok(value)
}

fn safe_branch_name(value: &str) -> Result<&str, ServiceError> {
    if value.len() > 512
        || value.contains("..")
        || value.ends_with('.')
        || !value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '/' | '_' | '-' | '.')
        })
    {
        return Err(ServiceError::new(
            "invalid_input",
            "The default branch is invalid.",
            false,
        ));
    }
    safe_git_ref(value)
}

fn safe_relative_path(path: &str) -> Result<&Path, ServiceError> {
    let relative = Path::new(path);
    if !relative.is_absolute()
        && relative
            .components()
            .all(|component| matches!(component, std::path::Component::Normal(_)))
    {
        Ok(relative)
    } else {
        Err(ServiceError::new(
            "invalid_input",
            "The repository-relative path is invalid.",
            false,
        ))
    }
}

fn missing_object(failure: &ProcessFailure) -> bool {
    failure.output.as_ref().is_some_and(|output| {
        let detail = format!("{}\n{}", output.stdout, output.stderr);
        detail.contains("does not exist")
            || detail.contains("exists on disk, but not in")
            || detail.contains("Not a valid object name")
            || detail.contains("Needed a single revision")
            || detail.contains("unknown revision or path")
    })
}

async fn rev_parse_optional(root: &Path, spec: String) -> Result<Option<String>, ServiceError> {
    match git_output(
        root,
        vec!["rev-parse".into(), "--verify".into(), spec.into()],
    )
    .await
    {
        Ok(value) => Ok(Some(value.trim().to_string())),
        Err(failure) if missing_object(&failure) => Ok(None),
        Err(failure) => Err(failure.error),
    }
}

/// Observe whether the exact confirmed plan bytes exist in the current commit
/// and the already-fetched remote default branch. This inspects Git objects
/// only. It never reads working-tree status and never mutates refs or history.
pub(crate) async fn observe_plan_git_propagation(
    root: &Path,
    confirmed_plan_path: &Path,
    working_plan_relative_path: &Path,
    default_branch: &str,
) -> Result<PlanGitPropagationObservation, ServiceError> {
    let default_branch = safe_branch_name(default_branch)?;
    let relative =
        safe_relative_path(working_plan_relative_path.to_str().ok_or_else(|| {
            ServiceError::new("invalid_input", "The plan path is invalid.", false)
        })?)?;
    let confirmed_blob = git_output(
        root,
        vec![
            "hash-object".into(),
            "--".into(),
            confirmed_plan_path.as_os_str().to_owned(),
        ],
    )
    .await
    .map_err(|failure| failure.error)?
    .trim()
    .to_string();
    let observed_head_commit = rev_parse_optional(root, "HEAD".to_string()).await?;
    let relative = relative.to_string_lossy();
    let head_blob = rev_parse_optional(root, format!("HEAD:{relative}")).await?;
    let remote_blob =
        rev_parse_optional(root, format!("origin/{default_branch}:{relative}")).await?;
    let committed_here = head_blob.as_deref() == Some(confirmed_blob.as_str());
    let shared = remote_blob.as_deref() == Some(confirmed_blob.as_str());
    let state = if shared {
        PlanGitPropagationState::Shared
    } else if committed_here {
        PlanGitPropagationState::CommittedNotShared
    } else {
        PlanGitPropagationState::NotCommitted
    };
    Ok(PlanGitPropagationObservation {
        confirmed_blob,
        observed_head_commit,
        committed_here,
        shared,
        state,
    })
}

async fn file_at_spec(root: &Path, spec: String) -> Result<Option<String>, ServiceError> {
    match git_output(root, vec!["show".into(), spec.into()]).await {
        Ok(content) => Ok(Some(content)),
        Err(failure) if missing_object(&failure) => Ok(None),
        Err(failure) => Err(failure.error),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_status(
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Vec<ChangeEntry>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    git_status_at(&root).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_review_status(
    worktree_path: String,
    base_branch: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Vec<ChangeEntry>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    git_review_at(&root, safe_git_ref(&base_branch)?).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_file_head(
    worktree_path: String,
    rel_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Option<String>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    let relative = safe_relative_path(&rel_path)?;
    file_at_spec(&root, format!("HEAD:{}", relative.to_string_lossy())).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_file_base(
    worktree_path: String,
    base_branch: String,
    rel_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Option<String>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    let relative = safe_relative_path(&rel_path)?;
    let merge_base = git(&root, &["merge-base", "HEAD", safe_git_ref(&base_branch)?]).await?;
    file_at_spec(
        &root,
        format!("{merge_base}:{}", relative.to_string_lossy()),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestRepository(PathBuf);

    impl TestRepository {
        async fn new() -> Self {
            let path = std::env::temp_dir().join(format!("exec-git-test-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            let repository = Self(path);
            repository.git(&["init", "-q"]).await;
            repository
                .git(&["config", "user.email", "git-tests@exec.local"])
                .await;
            repository
                .git(&["config", "user.name", "Exec Git Tests"])
                .await;
            repository
        }

        async fn git(&self, args: &[&str]) {
            git(&self.0, args).await.unwrap();
        }

        fn write(&self, path: &str, content: &str) {
            let path = self.0.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, content).unwrap();
        }
    }

    impl Drop for TestRepository {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn parses_status_and_numstat_without_filesystem_io() {
        let counts = parse_numstat("3\t1\tsrc/main.rs\0");
        let changes = parse_status(" M src/main.rs\0?? new.txt\0", &counts);
        assert_eq!(changes[0].path, "new.txt");
        assert_eq!(changes[0].status, 'U');
        assert_eq!(changes[1].additions, 3);
        assert_eq!(changes[1].deletions, 1);
    }

    #[test]
    fn validates_refs_and_relative_paths() {
        assert!(safe_git_ref("main").is_ok());
        assert!(safe_git_ref("--evil").is_err());
        assert!(safe_branch_name("release/2026.08").is_ok());
        assert!(safe_branch_name("main^{commit}").is_err());
        assert!(safe_branch_name("topic..main").is_err());
        assert!(safe_relative_path("src/main.rs").is_ok());
        assert!(safe_relative_path("../secret").is_err());
        assert!(safe_relative_path("/tmp/secret").is_err());
    }

    #[tokio::test]
    async fn repository_fingerprint_detects_a_plan_session_write() {
        let repository = TestRepository::new().await;
        repository.write("README.md", "before\n");
        repository.git(&["add", "README.md"]).await;
        repository.git(&["commit", "-qm", "initial"]).await;

        let before = repository_fingerprint(&repository.0).await.unwrap();
        repository.write("README.md", "after\n");
        let after = repository_fingerprint(&repository.0).await.unwrap();

        assert_ne!(before, after);
    }

    #[test]
    fn parses_nul_delimited_git_records_without_losing_rename_counts() {
        let counts =
            parse_numstat("3\t1\tsrc/a b.rs\x001\t0\t\x00old name.txt\x00new name.txt\x00");
        assert_eq!(counts.get("src/a b.rs"), Some(&(3, 1)));
        assert_eq!(counts.get("new name.txt"), Some(&(1, 0)));

        let changes = parse_status(
            " M src/a b.rs\0RM new name.txt\0old name.txt\0?? notes\t2026.txt\0",
            &counts,
        );
        assert_eq!(changes.len(), 3);
        assert_eq!(changes[0].path, "new name.txt");
        assert_eq!(changes[0].status, 'R');
        assert_eq!(changes[0].additions, 1);
        assert_eq!(changes[1].path, "notes\t2026.txt");
        assert_eq!(changes[1].status, 'U');
        assert_eq!(changes[2].path, "src/a b.rs");
        assert_eq!(changes[2].deletions, 1);
    }

    #[tokio::test]
    async fn real_repository_status_preserves_counts_and_arbitrary_file_names() {
        let repository = TestRepository::new().await;
        repository.write("package.json", "{\n  \"name\": \"before\"\n}\n");
        repository.write("old name.txt", "one\ntwo\n");
        repository.write("staged.txt", "before\n");
        repository.git(&["add", "."]).await;
        repository.git(&["commit", "-qm", "initial"]).await;

        repository.write("package.json", "{\n  \"name\": \"after\"\n}\nextra\n");
        repository
            .git(&["mv", "old name.txt", "new name.txt"])
            .await;
        repository.write("new name.txt", "one\ntwo\nthree\n");
        repository.write("staged.txt", "before\nafter\n");
        repository.git(&["add", "staged.txt"]).await;
        repository.write("notes\t2026.txt", "first\nsecond\n");

        let changes = git_status_at(&repository.0).await.unwrap();
        let by_path = changes
            .into_iter()
            .map(|change| (change.path.clone(), change))
            .collect::<HashMap<_, _>>();

        assert_eq!(by_path["package.json"].status, 'M');
        assert_eq!(by_path["package.json"].additions, 2);
        assert_eq!(by_path["package.json"].deletions, 1);
        assert_eq!(by_path["new name.txt"].status, 'R');
        assert_eq!(
            by_path["new name.txt"].previous_path.as_deref(),
            Some("old name.txt")
        );
        assert_eq!(by_path["new name.txt"].additions, 1);
        assert_eq!(by_path["staged.txt"].additions, 1);
        assert_eq!(by_path["notes\t2026.txt"].status, 'U');
        assert_eq!(by_path["notes\t2026.txt"].additions, 2);
    }

    #[tokio::test]
    async fn repository_without_a_first_commit_still_reports_changes() {
        let repository = TestRepository::new().await;
        repository.write("package.json", "{\n  \"name\": \"new\"\n}\n");

        let changes = git_status_at(&repository.0).await.unwrap();

        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].path, "package.json");
        assert_eq!(changes[0].status, 'U');
        assert_eq!(changes[0].additions, 3);
    }

    // --- AI review input capture ---------------------------------------------

    /// A repository with one commit on `main` and a task branch on top, which is
    /// the shape every workspace review actually runs against.
    async fn repository_with_task_branch() -> TestRepository {
        let repository = TestRepository::new().await;
        repository.write("README.md", "# Base\n");
        repository.write("src/keep.rs", "fn keep() {}\n");
        repository.write(".gitignore", "ignored/\n");
        repository.git(&["add", "."]).await;
        repository.git(&["commit", "-qm", "base"]).await;
        repository.git(&["branch", "-M", "main"]).await;
        repository.git(&["checkout", "-qb", "task"]).await;
        repository
    }

    fn indexes(repository: &TestRepository) -> PathBuf {
        let directory = repository.0.parent().unwrap().join(format!(
            "exec-review-indexes-{}",
            repository.0.file_name().unwrap().to_string_lossy()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    /// The one guarantee this whole module exists to provide. If capture read or
    /// wrote the person's index, an AI review would silently stage their work.
    #[tokio::test]
    async fn capture_never_reads_or_writes_the_persons_own_index() {
        let repository = repository_with_task_branch().await;
        let indexes = indexes(&repository);

        // A deliberately unusual index state: one file staged, one modified but
        // not staged. Neither may move.
        repository.write("staged.rs", "staged\n");
        repository.git(&["add", "staged.rs"]).await;
        repository.write("src/keep.rs", "fn keep() { /* edited */ }\n");
        // Read the index bytes with no Git command in between. `git status`
        // itself refreshes the stat cache, so a timestamp would prove nothing
        // about capture; the recorded content is the actual invariant.
        let index_file = repository.0.join(".git/index");
        let before = git(&repository.0, &["status", "--porcelain=v1"])
            .await
            .unwrap();
        let index_before = std::fs::read(&index_file).unwrap();

        let captured = capture_saved_tree(&repository.0, "main", &indexes)
            .await
            .expect("capture");

        assert_eq!(
            index_before,
            std::fs::read(&index_file).unwrap(),
            "capture must not write one byte of the person's index"
        );
        assert!(
            !repository.0.join(".git/index.lock").exists(),
            "capture must never take the lock that would block the person's own Git"
        );
        let after = git(&repository.0, &["status", "--porcelain=v1"])
            .await
            .unwrap();
        assert_eq!(
            before, after,
            "capture must leave staged and unstaged state exactly as the person left it"
        );
        assert!(
            captured.index_path.starts_with(&indexes),
            "the accepted index lives in Exec's managed directory, not in .git"
        );
        assert_ne!(captured.tree_oid, "");
        std::fs::remove_dir_all(&indexes).unwrap();
    }

    /// Saved means saved to disk, whether or not it was staged, and ignored
    /// content is not saved work at all.
    #[tokio::test]
    async fn capture_includes_every_saved_change_and_excludes_ignored_content() {
        let repository = repository_with_task_branch().await;
        let indexes = indexes(&repository);

        repository.write("src/keep.rs", "fn keep() { /* edited */ }\n");
        repository.write("added.rs", "fn added() {}\n");
        repository.git(&["add", "added.rs"]).await;
        repository.write("untracked.rs", "fn untracked() {}\n");
        repository.write("ignored/secret.rs", "fn ignored() {}\n");
        std::fs::remove_file(repository.0.join("README.md")).unwrap();

        let captured = capture_saved_tree(&repository.0, "main", &indexes)
            .await
            .expect("capture");
        let entries = tree_entries(&repository.0, &captured.tree_oid)
            .await
            .expect("entries");
        let paths: Vec<&str> = entries.iter().map(|entry| entry.path.as_str()).collect();

        assert!(
            paths.contains(&"added.rs"),
            "staged additions are saved work"
        );
        assert!(
            paths.contains(&"untracked.rs"),
            "unstaged, untracked, non-ignored files are saved work"
        );
        assert!(
            !paths.contains(&"README.md"),
            "a deleted file must not survive in the captured tree"
        );
        assert!(
            !paths.iter().any(|path| path.starts_with("ignored/")),
            "ignored content is not reviewed and must never be exported"
        );

        let range = review_range(&repository.0, &captured.merge_base, &captured.tree_oid)
            .await
            .expect("range");
        let changed: Vec<&str> = range
            .changes
            .iter()
            .map(|change| change.path.as_str())
            .collect();
        assert_eq!(
            changed,
            vec!["README.md", "added.rs", "src/keep.rs", "untracked.rs"]
        );
        assert!(!range.touches_submodule);
        std::fs::remove_dir_all(&indexes).unwrap();
    }

    /// A finding must reopen what the reviewer read, not whatever a person
    /// saved after the review began. This is the boundary that protects a
    /// current worktree from being presented as historical AI evidence.
    #[tokio::test]
    async fn review_file_diff_reads_the_captured_tree_not_the_live_worktree() {
        let repository = repository_with_task_branch().await;
        let indexes = indexes(&repository);
        repository.write("src/keep.rs", "fn keep() { /* reviewed */ }\n");
        let captured = capture_saved_tree(&repository.0, "main", &indexes)
            .await
            .expect("capture");

        // This is saved after the review's tree was accepted. It must not be
        // visible in either side of the finding diff.
        repository.write("src/keep.rs", "fn keep() { /* newer */ }\n");
        let diff = review_file_diff(
            &repository.0,
            &captured.merge_base,
            &captured.tree_oid,
            "src/keep.rs",
        )
        .await
        .expect("read captured finding")
        .expect("captured path is changed");

        assert_eq!(diff.change.path, "src/keep.rs");
        assert_eq!(diff.original, "fn keep() {}\n");
        assert_eq!(diff.modified, "fn keep() { /* reviewed */ }\n");
        std::fs::remove_dir_all(&indexes).unwrap();
    }

    /// Staleness is exactly "the tree ids differ". Anything cheaper would report
    /// a review as current after the code it described had already changed.
    #[tokio::test]
    async fn the_current_tree_matches_a_capture_until_content_actually_changes() {
        let repository = repository_with_task_branch().await;
        let indexes = indexes(&repository);
        repository.write("src/keep.rs", "fn keep() { /* edited */ }\n");

        let captured = capture_saved_tree(&repository.0, "main", &indexes)
            .await
            .expect("capture");
        assert_eq!(
            current_saved_tree(&repository.0, &indexes).await.unwrap(),
            captured.tree_oid,
            "nothing changed, so the review still describes what is saved"
        );

        // Staging alone moves no bytes on disk, so it must not invalidate a review.
        repository.git(&["add", "."]).await;
        assert_eq!(
            current_saved_tree(&repository.0, &indexes).await.unwrap(),
            captured.tree_oid,
            "staging is not a content change"
        );

        repository.write("src/keep.rs", "fn keep() { /* edited again */ }\n");
        assert_ne!(
            current_saved_tree(&repository.0, &indexes).await.unwrap(),
            captured.tree_oid,
            "a real edit makes the stored review describe an earlier version"
        );

        // The staleness check proves its answer the same way the capture does,
        // by staging twice and requiring agreement. A single pass could name a
        // tree that existed only between two writes, and a review would be
        // reported stale - or current - for a state that was never saved.
        let first = current_saved_tree(&repository.0, &indexes).await.unwrap();
        let second = current_saved_tree(&repository.0, &indexes).await.unwrap();
        assert_eq!(
            first, second,
            "a quiet worktree must answer the same way every time"
        );
        // Neither pass leaves an index behind: they are named, so a leak would
        // be a file that still exists here.
        for name in ["current-a", "current-b"] {
            assert!(!indexes.join(name).exists(), "{name} outlived its check");
        }
        std::fs::remove_dir_all(&indexes).unwrap();
    }

    /// A repository with no merge base against the configured branch has no
    /// range to review, and the person is told which branch is the problem.
    #[tokio::test]
    async fn capture_refuses_when_the_comparison_base_cannot_be_resolved() {
        let repository = repository_with_task_branch().await;
        let indexes = indexes(&repository);

        assert!(matches!(
            capture_saved_tree(&repository.0, "branch-that-does-not-exist", &indexes).await,
            Err(ReviewCaptureError::BaseUnavailable)
        ));

        let unborn = TestRepository::new().await;
        unborn.write("only.rs", "fn only() {}\n");
        assert!(
            matches!(
                capture_saved_tree(&unborn.0, "main", &indexes).await,
                Err(ReviewCaptureError::BaseUnavailable)
            ),
            "a repository with no history has nothing to compare against"
        );
        std::fs::remove_dir_all(&indexes).unwrap();
    }

    /// The export is the security boundary: a reviewer gets source and nothing
    /// that points back at the repository it came from.
    #[tokio::test]
    async fn the_export_contains_the_captured_content_and_no_repository_pointer() {
        let repository = repository_with_task_branch().await;
        let indexes = indexes(&repository);
        repository.write("src/keep.rs", "fn keep() { /* edited */ }\n");
        repository.write("untracked.rs", "fn untracked() {}\n");
        repository.write("ignored/secret.rs", "leak\n");

        let captured = capture_saved_tree(&repository.0, "main", &indexes)
            .await
            .expect("capture");
        let destination = indexes.join("export");
        export_tree_to_directory(&repository.0, &captured.index_path, &destination)
            .await
            .expect("export");

        assert_eq!(
            std::fs::read_to_string(destination.join("src/keep.rs")).unwrap(),
            "fn keep() { /* edited */ }\n"
        );
        assert!(destination.join("untracked.rs").exists());
        assert!(
            !destination.join("ignored").exists(),
            "ignored content must not reach a provider"
        );

        // No `.git` anywhere: no repository, no worktree file, no pointer.
        let mut stack = vec![destination.clone()];
        while let Some(directory) = stack.pop() {
            for entry in std::fs::read_dir(&directory).unwrap() {
                let entry = entry.unwrap();
                assert_ne!(
                    entry.file_name(),
                    std::ffi::OsStr::new(".git"),
                    "the export must contain no repository-control entry"
                );
                if entry.file_type().unwrap().is_dir() {
                    stack.push(entry.path());
                }
            }
        }
        std::fs::remove_dir_all(&indexes).unwrap();
    }

    /// A pin keeps the reviewed object alive; cleanup removes only its own pin.
    #[tokio::test]
    async fn a_pin_is_idempotent_for_its_own_object_and_refuses_another() {
        let repository = repository_with_task_branch().await;
        let indexes = indexes(&repository);
        repository.write("src/keep.rs", "fn keep() { /* one */ }\n");
        let first = capture_saved_tree(&repository.0, "main", &indexes)
            .await
            .expect("capture");
        repository.write("src/keep.rs", "fn keep() { /* two */ }\n");
        let second = capture_saved_tree(&repository.0, "main", &indexes)
            .await
            .expect("capture");
        assert_ne!(first.tree_oid, second.tree_oid);

        let ref_name = "refs/exec/reviews/batch_test";
        pin_review_tree(&repository.0, ref_name, &first.tree_oid)
            .await
            .expect("pin");
        pin_review_tree(&repository.0, ref_name, &first.tree_oid)
            .await
            .expect("re-pinning the same object is a retry, not a conflict");
        assert!(
            matches!(
                pin_review_tree(&repository.0, ref_name, &second.tree_oid).await,
                Err(ReviewCaptureError::Unstable)
            ),
            "one batch identity must never name two different trees"
        );

        // Cleanup states the object it believes it owns, so it cannot delete a
        // ref that something else has since moved.
        unpin_review_tree(&repository.0, ref_name, &second.tree_oid).await;
        assert_eq!(
            rev_parse_optional(&repository.0, ref_name.to_string())
                .await
                .unwrap()
                .as_deref(),
            Some(first.tree_oid.as_str()),
            "a mismatched expected object must not delete the pin"
        );
        unpin_review_tree(&repository.0, ref_name, &first.tree_oid).await;
        assert_eq!(
            rev_parse_optional(&repository.0, ref_name.to_string())
                .await
                .unwrap(),
            None
        );
        std::fs::remove_dir_all(&indexes).unwrap();
    }

    #[test]
    fn tree_listings_and_raw_diffs_are_parsed_without_filesystem_io() {
        let entries = parse_tree_entries(
            "100644 blob abc123    42\tsrc/main.rs\x00120000 blob def456     9\tlink\x00160000 commit fff     -\tvendor/sub\x00",
        );
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].size, 42);
        assert!(!entries[0].is_symlink());
        assert!(entries[1].is_symlink());
        assert_eq!(entries[2].size, 0, "a submodule reports no byte count");

        // A changed submodule is only visible through the raw format's modes.
        let range = parse_raw_diff(
            ":160000 160000 aaa bbb M\x00vendor/sub\x00",
            &HashMap::new(),
        );
        assert!(range.touches_submodule);

        // A rename carries source then destination; the destination is the
        // identity every other view uses.
        let mut counts = HashMap::new();
        counts.insert("new name.txt".to_string(), (1u64, 0u64));
        let range = parse_raw_diff(
            ":100644 100644 aaa bbb R100\x00old name.txt\x00new name.txt\x00:100644 000000 ccc ddd D\x00gone.rs\x00",
            &counts,
        );
        assert!(!range.touches_submodule);
        assert_eq!(range.changes.len(), 2);
        assert_eq!(range.changes[0].path, "gone.rs");
        assert_eq!(range.changes[0].status, 'D');
        assert_eq!(range.changes[1].path, "new name.txt");
        assert_eq!(range.changes[1].status, 'R');
        assert_eq!(
            range.changes[1].previous_path.as_deref(),
            Some("old name.txt")
        );
        assert_eq!(range.changes[1].additions, 1);
    }

    #[tokio::test]
    async fn plan_propagation_uses_exact_git_blobs_for_all_three_states() {
        let repository = TestRepository::new().await;
        let relative = Path::new(".exec/plans/release/plan.md");
        repository.write("confirmed-plan.md", "# Release\n");
        repository.write(relative.to_str().unwrap(), "# Release\n");

        let observation = observe_plan_git_propagation(
            &repository.0,
            &repository.0.join("confirmed-plan.md"),
            relative,
            "main",
        )
        .await
        .unwrap();
        assert_eq!(observation.state, PlanGitPropagationState::NotCommitted);
        assert!(!observation.committed_here);
        assert!(!observation.shared);

        repository
            .git(&["add", ".exec/plans/release/plan.md"])
            .await;
        repository.git(&["commit", "-qm", "confirm plan"]).await;
        let observation = observe_plan_git_propagation(
            &repository.0,
            &repository.0.join("confirmed-plan.md"),
            relative,
            "main",
        )
        .await
        .unwrap();
        assert_eq!(
            observation.state,
            PlanGitPropagationState::CommittedNotShared
        );
        assert!(observation.committed_here);
        assert!(!observation.shared);

        repository
            .git(&["update-ref", "refs/remotes/origin/main", "HEAD"])
            .await;
        let observation = observe_plan_git_propagation(
            &repository.0,
            &repository.0.join("confirmed-plan.md"),
            relative,
            "main",
        )
        .await
        .unwrap();
        assert_eq!(observation.state, PlanGitPropagationState::Shared);
        assert!(observation.shared);
    }
}
