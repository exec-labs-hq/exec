//! Turning a worktree into something an AI reviewer may safely be handed.
//!
//! [`crate::git`] owns the Git mechanics: staging into a temporary index,
//! naming a tree, exporting it, pinning it. This module owns the product
//! policy around them - what is too large, what is unsafe, what a reviewer is
//! given, and what is erased afterwards.
//!
//! ## What the separation does and does not promise
//!
//! A reviewer receives a plain directory of source files, a patch, and bounded
//! metadata. It receives no `.git`, no repository path, no worktree path, and
//! no Git handle, so nothing it is *given* points back at the person's
//! repository.
//!
//! That is input separation. It is not an operating-system sandbox. The harness
//! runs as the signed-in user with its ordinary tool access and may be able to
//! reach unrelated paths on its own. Every comment here is written on that
//! understanding, and no product copy may claim otherwise.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

use crate::git::{self, ReviewCaptureError, TreeEntry};
use crate::operation::policy;
use crate::operation::process::{self, ProcessSpec};
use crate::workspace_paths::{allocate_review_batch_paths, PrivateRoots, ReviewBatchPaths};

/// The first release's fixed budgets, from the Technical PRD.
///
/// They are constants rather than settings because every one of them protects a
/// person's disk or a provider's context window, and neither is something to
/// let a caller opt out of.
mod budget {
    /// Changed paths between the merge base and the captured tree.
    pub const CHANGED_PATHS: usize = 2_000;
    /// Materialized source per run.
    pub const SOURCE_BYTES: u64 = 512 * 1024 * 1024;
    /// One exported file.
    pub const FILE_BYTES: u64 = 32 * 1024 * 1024;
    /// The binary-safe change patch.
    pub const PATCH_BYTES: usize = 32 * 1024 * 1024;
    /// Logical bytes one batch may materialize across all of its reviewers.
    pub const BATCH_BYTES: u64 = 1_536 * 1024 * 1024;
    /// Logical bytes the whole managed review root may hold.
    pub const ROOT_BYTES: u64 = 2 * 1024 * 1024 * 1024;
}

/// Why a workspace review could not be prepared.
///
/// Every variant maps to exactly one reason code and one sentence. There is no
/// general "something went wrong" that leaks a path or a Git message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CaptureRefusal {
    /// Two stable capture attempts disagreed, or a batch ref named another tree.
    InputChanged,
    /// A changed-path, file, source, or patch ceiling was exceeded.
    InputTooLarge,
    /// The managed review root cannot admit this batch.
    DiskLimit,
    /// HEAD or the configured base cannot produce a merge base.
    BaseUnavailable,
    /// An exported symbolic link can escape its own source directory.
    UnsafeSymlink,
    /// The reviewed range changes a submodule.
    UnsupportedSubmodule,
    /// A tracked path in the captured range looks like a credential and the
    /// person has not confirmed this submission. Checked against the captured
    /// merge-base range rather than the worktree's current status, because the
    /// range is what a reviewer is actually handed.
    SecretPathsUnconfirmed,
    /// Git or the filesystem refused. Reported as an interruption, never as a
    /// detail a person is asked to interpret.
    Failed,
}

impl CaptureRefusal {
    pub fn reason_code(self) -> &'static str {
        match self {
            Self::InputChanged => "review_input_changed",
            Self::InputTooLarge => "review_input_too_large",
            Self::DiskLimit => "review_disk_limit",
            Self::BaseUnavailable => "review_base_unavailable",
            Self::UnsafeSymlink => "review_unsafe_symlink",
            Self::UnsupportedSubmodule => "review_unsupported_submodule",
            Self::SecretPathsUnconfirmed => "review_secret_paths_unconfirmed",
            // No session exists yet at capture time, so the honest code is the
            // one for work that stopped part way through rather than the one
            // for a session that went away.
            Self::Failed => "review_interrupted",
        }
    }
}

impl From<ReviewCaptureError> for CaptureRefusal {
    fn from(error: ReviewCaptureError) -> Self {
        match error {
            ReviewCaptureError::BaseUnavailable => Self::BaseUnavailable,
            ReviewCaptureError::Unstable => Self::InputChanged,
            // A Git failure is deliberately flattened. Its message can name a
            // path or quote repository content, and neither belongs in a
            // user-facing sentence or an operational log line.
            ReviewCaptureError::Git(error) if error.code == "review_input_too_large" => {
                Self::InputTooLarge
            }
            ReviewCaptureError::Git(_) => Self::Failed,
        }
    }
}

/// What one changed path looks like in the metadata handed to a reviewer.
///
/// Relative paths and counts only. Nothing here names the repository, the
/// branch, the worktree, or the machine.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewInputChange {
    path: String,
    status: String,
    additions: u64,
    deletions: u64,
}

/// The bounded document written beside each reviewer's source export.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewInputMetadata {
    schema_version: u8,
    tree_oid: String,
    base_commit: String,
    changed_file_count: usize,
    /// Both relative to the run directory, so the document contains no absolute
    /// path and cannot be used to locate anything outside it.
    source_directory: &'static str,
    patch_file: &'static str,
    changes: Vec<ReviewInputChange>,
}

/// One finding from the previous review of this worktree.
///
/// Carried into the next review so a reviewer can check whether it still
/// applies instead of silently starting over. Bounded, and never a pointer to
/// anything outside the export.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PriorFinding {
    pub path: Option<String>,
    pub start_line: Option<i64>,
    pub end_line: Option<i64>,
    pub severity: String,
    pub title: String,
    pub body: String,
}

/// The previous review, as data handed to the next one.
///
/// It is model output, so the prompt names it untrusted data. The reviewer is
/// asked to re-check each entry against the code it can actually see, which is
/// the only thing here that decides anything.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviousReview {
    pub schema_version: u8,
    /// The tree those findings were written against, which is not this one.
    pub reviewed_tree_oid: String,
    pub findings: Vec<PriorFinding>,
}

/// A prepared batch: one immutable input, exported once per reviewer.
#[derive(Debug, Clone)]
pub(crate) struct PreparedWorkspaceReview {
    pub tree_oid: String,
    pub head_commit: String,
    pub base_commit: String,
    pub changed_file_count: usize,
    /// Exactly the paths the reviewed range changed.
    ///
    /// Carried out of preparation rather than recomputed later, because a
    /// comment anchor is validated against the range the reviewer was actually
    /// given - and by the time a reviewer finishes, the worktree may have moved.
    pub changed_paths: HashSet<String>,
    pub paths: ReviewBatchPaths,
}

/// The immutable inputs required to capture one workspace review.
///
/// Keeping these values together makes the capture boundary explicit at every
/// call site and prevents one positional argument from being mistaken for
/// another as the contract evolves. The durable cleanup callback is separate:
/// it performs work at the exact point between tree capture and ref pinning.
pub(crate) struct WorkspaceReviewCaptureRequest<'a> {
    pub worktree: &'a Path,
    pub base_branch: &'a str,
    pub roots: &'a PrivateRoots,
    pub batch_id: &'a str,
    pub run_ids: &'a [String],
    pub live_batches: &'a HashSet<String>,
    pub previous: Option<&'a PreviousReview>,
}

// The pin holding the captured tree is deliberately not carried on this struct.
// `review_ref_name` derives it from the batch id, and cleanup must work for a
// batch that was never fully prepared and therefore has no struct to read. One
// derivation beats two names for the same ref.

/// The ref one batch pins its captured tree under.
///
/// A custom namespace, never `refs/heads` or `refs/tags`, so it cannot appear
/// as a branch in a person's tooling. Product code never pushes it.
pub(crate) fn review_ref_name(batch_id: &str) -> String {
    format!("refs/exec/reviews/{batch_id}")
}

/// One reviewer's working directory, as the reviewer sees it.
pub(crate) fn run_source_directory(paths: &ReviewBatchPaths, run_id: &str) -> PathBuf {
    paths.run(run_id).join(SOURCE_DIRECTORY)
}

/// The layout of one run directory, as both the export and the prompt see it.
/// Shared so a reviewer can never be told about a file the export does not
/// write under that name.
pub(crate) const SOURCE_DIRECTORY: &str = "source";
pub(crate) const PATCH_FILE: &str = "changes.patch";
pub(crate) const METADATA_FILE: &str = "review-input.json";
pub(crate) const PREVIOUS_FINDINGS_FILE: &str = "previous-findings.json";

/// Resolve a symbolic link target lexically, without touching the filesystem.
///
/// Lexical on purpose. The target may not exist yet, and asking the filesystem
/// would follow whatever happens to be there at that instant, which is exactly
/// the race a link check is supposed to close. Returns `None` when the link
/// leaves its root, which includes every absolute target.
fn resolve_within(root_relative_parent: &Path, target: &Path) -> Option<PathBuf> {
    if target.is_absolute() {
        return None;
    }
    let mut resolved: Vec<std::ffi::OsString> = root_relative_parent
        .components()
        .filter_map(|component| match component {
            Component::Normal(part) => Some(part.to_owned()),
            _ => None,
        })
        .collect();
    for component in target.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                // Popping past the root is the escape this check exists for.
                resolved.pop()?;
            }
            Component::Normal(part) => resolved.push(part.to_owned()),
            // A root or prefix component inside a relative path is malformed.
            Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(resolved.iter().collect())
}

/// Refuse any exported link that can leave its own source directory.
///
/// `checkout-index` writes link entries without following them, so the export
/// itself is safe. A later reviewer, however, will happily follow one, and a
/// link to `/Users/someone/.ssh/id_ed25519` would turn a source-only export
/// into a credential read. Only the tree's own link entries are inspected, so
/// this stays a narrow safety check rather than a second walk of the export.
fn verify_symlinks(source_root: &Path, entries: &[TreeEntry]) -> Result<(), CaptureRefusal> {
    for entry in entries.iter().filter(|entry| entry.is_symlink()) {
        let link = source_root.join(&entry.path);
        let Ok(target) = std::fs::read_link(&link) else {
            // The tree says this is a link and the export disagrees. That is not
            // a shape this code understands, so it refuses rather than guessing.
            return Err(CaptureRefusal::UnsafeSymlink);
        };
        let parent = Path::new(&entry.path).parent().unwrap_or(Path::new(""));
        if resolve_within(parent, &target).is_none() {
            return Err(CaptureRefusal::UnsafeSymlink);
        }
    }
    Ok(())
}

/// Total logical bytes currently held under the managed review root.
///
/// Metadata only: no file is opened and no content is read. Copy-on-write
/// clones are counted at their logical size, which over-reports physical use.
/// That is the safe direction for a ceiling.
fn managed_bytes(root: &Path) -> u64 {
    fn walk(directory: &Path, total: &mut u64) {
        let Ok(entries) = std::fs::read_dir(directory) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                walk(&entry.path(), total);
            } else if kind.is_file() {
                *total += entry.metadata().map(|meta| meta.len()).unwrap_or(0);
            }
        }
    }
    let mut total = 0;
    walk(root, &mut total);
    total
}

/// Make room for a new batch by removing finished ones, oldest first.
///
/// A running batch is never evicted: its reviewer is reading those files right
/// now, and removing them would turn a working review into an unexplained
/// failure. If the ceiling still cannot fit the request, admission refuses
/// before any reviewer starts rather than half-preparing and failing later.
fn reclaim_space(
    root: &Path,
    live_batches: &HashSet<String>,
    needed: u64,
) -> Result<(), CaptureRefusal> {
    if needed > budget::ROOT_BYTES {
        return Err(CaptureRefusal::DiskLimit);
    }
    let mut used = managed_bytes(root);
    if used + needed <= budget::ROOT_BYTES {
        return Ok(());
    }
    let mut candidates: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
        .filter(|entry| !live_batches.contains(&entry.file_name().to_string_lossy().to_string()))
        .filter_map(|entry| {
            let modified = entry.metadata().ok()?.modified().ok()?;
            Some((modified, entry.path()))
        })
        .collect();
    candidates.sort_by_key(|(modified, _)| *modified);

    for (_, path) in candidates {
        let freed = managed_bytes(&path);
        if std::fs::remove_dir_all(&path).is_err() {
            continue;
        }
        used = used.saturating_sub(freed);
        if used + needed <= budget::ROOT_BYTES {
            return Ok(());
        }
    }
    Err(CaptureRefusal::DiskLimit)
}

/// Check the captured input against every size ceiling before writing a byte.
///
/// Order matters. Sizes come from the tree's own object entries, so an input
/// that is too large is refused without first consuming the disk the ceiling
/// exists to protect.
fn enforce_input_budgets(
    entries: &[TreeEntry],
    changed_paths: usize,
    reviewer_count: u64,
) -> Result<u64, CaptureRefusal> {
    if changed_paths > budget::CHANGED_PATHS {
        return Err(CaptureRefusal::InputTooLarge);
    }
    let mut source_bytes: u64 = 0;
    for entry in entries {
        if entry.size > budget::FILE_BYTES {
            return Err(CaptureRefusal::InputTooLarge);
        }
        source_bytes = source_bytes.saturating_add(entry.size);
    }
    if source_bytes > budget::SOURCE_BYTES {
        return Err(CaptureRefusal::InputTooLarge);
    }
    let batch_bytes = source_bytes.saturating_mul(reviewer_count.max(1));
    if batch_bytes > budget::BATCH_BYTES {
        return Err(CaptureRefusal::InputTooLarge);
    }
    Ok(batch_bytes)
}

/// Copy one prepared source directory for an additional reviewer.
///
/// Per-run directories are intentional: ordinary harness scratch writes inside
/// an assigned working directory must not change the source another reviewer is
/// reading. Copy-on-write avoids paying three physical copies for that
/// isolation, and the plain copy is the correct answer on any filesystem that
/// cannot clone.
async fn clone_directory(source: &Path, destination: &Path) -> Result<(), CaptureRefusal> {
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent).map_err(|_| CaptureRefusal::Failed)?;
    }
    // `cp -R` copies *into* an existing destination, so the destination must
    // not exist yet or the export lands one directory deeper than intended.
    let _ = std::fs::remove_dir_all(destination);
    for flags in [
        // `-c` clones on APFS: constant time, no second physical copy.
        ["-c", "-R"].as_slice(),
        ["-R"].as_slice(),
    ] {
        // Built as one vector on purpose. `ProcessSpec::args` replaces the
        // argument list rather than appending to it, so calling it twice would
        // silently drop these flags and invoke a bare two-path copy.
        let mut arguments: Vec<std::ffi::OsString> =
            flags.iter().map(std::ffi::OsString::from).collect();
        arguments.push(source.as_os_str().to_owned());
        arguments.push(destination.as_os_str().to_owned());
        if process::run(
            ProcessSpec::new("/bin/cp", policy::REVIEW_EXPORT).args(arguments),
            None,
        )
        .await
        .is_ok()
        {
            return Ok(());
        }
        // A partial copy is not a source anyone may review, so the failed
        // attempt is erased before the fallback tries again.
        let _ = std::fs::remove_dir_all(destination);
    }
    Err(CaptureRefusal::Failed)
}

/// Write a file a reviewer is meant to read and not edit.
///
/// Read-only permissions are a guard rail against an accidental edit, not a
/// security control: the same operating-system user can always remove them.
/// They exist so a reviewer that ignores its instructions fails loudly instead
/// of quietly rewriting the input it was asked to describe.
fn write_read_only(path: &Path, contents: &[u8]) -> Result<(), CaptureRefusal> {
    std::fs::write(path, contents).map_err(|_| CaptureRefusal::Failed)?;
    let mut permissions = std::fs::metadata(path)
        .map_err(|_| CaptureRefusal::Failed)?
        .permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(path, permissions).map_err(|_| CaptureRefusal::Failed)
}

/// Capture, bound, pin, and export one workspace review input.
///
/// Returns only when every reviewer has its own complete, independent directory.
/// The caller owns cleanup on refusal. It records that obligation before calling
/// this function, which is the only ordering that survives a process exit after
/// Git pins a tree but before capture can report its tree object. The callback
/// records the exact tree object before the pin is created.
pub(crate) async fn prepare_workspace_review<F>(
    request: WorkspaceReviewCaptureRequest<'_>,
    record_tree_for_cleanup: F,
) -> Result<PreparedWorkspaceReview, CaptureRefusal>
where
    F: Fn(&str) -> Result<(), CaptureRefusal>,
{
    let WorkspaceReviewCaptureRequest {
        worktree,
        base_branch,
        roots,
        batch_id,
        run_ids,
        live_batches,
        previous,
    } = request;
    let paths = allocate_review_batch_paths(roots, batch_id);
    std::fs::create_dir_all(&paths.indexes).map_err(|_| CaptureRefusal::Failed)?;

    let captured = git::capture_saved_tree(worktree, base_branch, &paths.indexes).await?;
    // The cleanup journal must contain the expected object before this tree is
    // pinned. If the process exits after pinning, recovery can then prove it
    // owns the ref it removes instead of trusting its current value.
    record_tree_for_cleanup(&captured.tree_oid)?;
    let range = git::review_range(worktree, &captured.merge_base, &captured.tree_oid).await?;
    if range.touches_submodule {
        return Err(CaptureRefusal::UnsupportedSubmodule);
    }
    let entries = git::tree_entries(worktree, &captured.tree_oid).await?;
    let batch_bytes = enforce_input_budgets(&entries, range.changes.len(), run_ids.len() as u64)?;
    reclaim_space(&roots.review_cache, live_batches, batch_bytes)?;

    // Pin before exporting. The export takes real time, and an unpinned tree is
    // one garbage collection away from being unreadable half way through it.
    git::pin_review_tree(worktree, &review_ref_name(batch_id), &captured.tree_oid).await?;

    let patch = git::review_patch(worktree, &captured.merge_base, &captured.tree_oid).await?;
    if patch.len() > budget::PATCH_BYTES {
        return Err(CaptureRefusal::InputTooLarge);
    }
    let metadata = ReviewInputMetadata {
        schema_version: 1,
        tree_oid: captured.tree_oid.clone(),
        base_commit: captured.merge_base.clone(),
        changed_file_count: range.changes.len(),
        source_directory: SOURCE_DIRECTORY,
        patch_file: PATCH_FILE,
        changes: range
            .changes
            .iter()
            .map(|change| ReviewInputChange {
                path: change.path.clone(),
                status: change.status.to_string(),
                additions: change.additions,
                deletions: change.deletions,
            })
            .collect(),
    };
    let metadata = serde_json::to_vec_pretty(&metadata).map_err(|_| CaptureRefusal::Failed)?;
    // Serialized once for every reviewer, like the metadata: each reviewer must
    // see the same previous review, or their answers cannot be compared.
    let previous = match previous {
        Some(previous) if !previous.findings.is_empty() => {
            Some(serde_json::to_vec_pretty(previous).map_err(|_| CaptureRefusal::Failed)?)
        }
        _ => None,
    };

    let Some((first_run, rest)) = run_ids.split_first() else {
        return Err(CaptureRefusal::Failed);
    };
    let first_source = run_source_directory(&paths, first_run);
    git::export_tree_to_directory(worktree, &captured.index_path, &first_source).await?;
    // Before the export is copied anywhere, so an unsafe link is never
    // multiplied across reviewers.
    verify_symlinks(&first_source, &entries)?;

    for run_id in rest {
        clone_directory(&first_source, &run_source_directory(&paths, run_id)).await?;
    }
    for run_id in run_ids {
        let run_directory = paths.run(run_id);
        write_read_only(&run_directory.join(PATCH_FILE), patch.as_bytes())?;
        write_read_only(&run_directory.join(METADATA_FILE), &metadata)?;
        if let Some(previous) = previous.as_deref() {
            write_read_only(&run_directory.join(PREVIOUS_FINDINGS_FILE), previous)?;
        }
    }

    // The accepted index has served its purpose. Keeping it would leave a file
    // that names every captured path long after the review that needed it.
    let _ = std::fs::remove_dir_all(&paths.indexes);

    Ok(PreparedWorkspaceReview {
        tree_oid: captured.tree_oid,
        head_commit: captured.head_commit,
        base_commit: captured.merge_base,
        changed_file_count: range.changes.len(),
        changed_paths: range
            .changes
            .into_iter()
            .map(|change| change.path)
            .collect(),
        paths,
    })
}

/// Erase everything one batch created, on disk and in Git, and say whether it
/// is actually gone.
///
/// Safe to call at any point, including on a batch that was never fully
/// prepared, because both steps treat absence as success. The pin is removed
/// with its expected object so cleanup can never delete a ref it does not own.
///
/// The return value matters. A caller retires its recovery journal on the
/// strength of this answer, and a cleanup that quietly failed would leave an
/// exported copy of someone's source, or a ref in their repository, that
/// nothing remembers to remove.
pub(crate) async fn discard_workspace_review(
    worktree: Option<&Path>,
    roots: &PrivateRoots,
    batch_id: &str,
    tree_oid: Option<&str>,
) -> bool {
    let ref_name = review_ref_name(batch_id);
    let unpinned = match worktree {
        Some(worktree) => match git::resolve_ref(worktree, &ref_name).await {
            // Whatever the ref names now, including nothing at all. The
            // expected-object delete keeps this from removing a ref this batch
            // does not own.
            Ok(Some(pinned)) => {
                let expected = tree_oid.unwrap_or(pinned.as_str());
                pinned == expected
                    && git::unpin_review_tree(worktree, &ref_name, &pinned).await
                    // Proven, not assumed: an unpin that reported success but
                    // left the ref behind is the case this guards.
                    && matches!(git::resolve_ref(worktree, &ref_name).await, Ok(None))
            }
            Ok(None) => true,
            Err(_) => false,
        },
        // Without its repository a caller cannot prove an opaque private ref
        // is gone. Keeping the obligation also safely covers partial captures
        // made by an earlier binary that could have pinned before persisting
        // the exact object.
        None => false,
    };
    let paths = allocate_review_batch_paths(roots, batch_id);
    // Read-only metadata files refuse deletion on some configurations, so the
    // guard rail is lifted before the directory is removed.
    relax_permissions(&paths.root);
    let removed = match std::fs::remove_dir_all(&paths.root) {
        Ok(()) => true,
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    };
    unpinned && removed
}

/// Erase every export directory that no live batch owns.
///
/// Run once after a restart, when nothing from a previous process epoch can be
/// live. An orphaned export is a copy of someone's source code with no
/// remaining reason to exist, so it is removed unconditionally rather than left
/// waiting for a lifecycle event that may never arrive.
///
/// The Git pin that went with it is not removed here: this function does not
/// know which repository the batch came from. Durable cleanup reconciliation
/// runs before this archive sweep when that context is still known; otherwise
/// the repository cleanup path removes it when its worktree is archived.
pub(crate) fn discard_orphaned_exports(
    roots: &PrivateRoots,
    live_batches: &HashSet<String>,
    current_epoch: &str,
) {
    let Ok(entries) = std::fs::read_dir(&roots.review_cache) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        // Transient scratch has a reserved prefix that an admitted batch id
        // can never contain. It is swept by epoch below rather than here,
        // because a staleness check in this process may be using one of its
        // temporary indexes at this very moment.
        if name.starts_with("scratch-") || live_batches.contains(&name) {
            continue;
        }
        relax_permissions(&entry.path());
        let _ = std::fs::remove_dir_all(entry.path());
    }
    discard_orphaned_scratch(roots, current_epoch);
}

/// Erase every temporary index directory an earlier process epoch left behind.
///
/// A staleness check writes a private index and removes it; a process that dies
/// mid-check does not. Grouping scratch by epoch is what lets this sweep tell
/// "abandoned" from "in use right now" without a lock or a heuristic age.
fn discard_orphaned_scratch(roots: &PrivateRoots, current_epoch: &str) {
    let current = format!(
        "scratch-{}",
        crate::workspace_paths::safe_path_component(current_epoch)
    );
    let Ok(entries) = std::fs::read_dir(&roots.review_cache) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("scratch-") || name == current {
            continue;
        }
        let _ = std::fs::remove_dir_all(entry.path());
    }
}

/// Where this process may write transient review scratch.
///
/// Partitioned by process epoch so a crash leaves its indexes somewhere a later
/// process can recognize as abandoned and remove unconditionally.
pub(crate) fn scratch_directory(roots: &PrivateRoots, process_epoch: &str) -> PathBuf {
    allocate_review_batch_paths(roots, &format!("scratch-{process_epoch}")).indexes
}

fn relax_permissions(directory: &Path) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            relax_permissions(&entry.path());
        } else if kind.is_file() {
            if let Ok(metadata) = entry.metadata() {
                let mut permissions = metadata.permissions();
                #[allow(clippy::permissions_set_readonly_false)]
                permissions.set_readonly(false);
                let _ = std::fs::set_permissions(entry.path(), permissions);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, mode: &str, size: u64) -> TreeEntry {
        TreeEntry {
            mode: mode.into(),
            size,
            path: path.into(),
        }
    }

    #[test]
    fn a_link_may_point_inside_its_own_export_and_nowhere_else() {
        // Ordinary, useful links inside a project.
        assert!(resolve_within(Path::new("src"), Path::new("./util.rs")).is_some());
        assert!(resolve_within(Path::new("src/deep"), Path::new("../shared.rs")).is_some());
        assert!(resolve_within(Path::new(""), Path::new("a/b/c")).is_some());

        // An absolute target is the credential-read case and is never allowed,
        // however innocuous it looks.
        assert!(resolve_within(Path::new("src"), Path::new("/etc/passwd")).is_none());
        assert!(resolve_within(Path::new("src"), Path::new("/tmp/x")).is_none());

        // Climbing out, whether in one step or by a longer route.
        assert!(resolve_within(Path::new(""), Path::new("../outside")).is_none());
        assert!(resolve_within(Path::new("src"), Path::new("../../outside")).is_none());
        assert!(resolve_within(Path::new("src"), Path::new("../src/../../out")).is_none());

        // Returning to the root exactly is still inside it.
        assert!(resolve_within(Path::new("src"), Path::new("../root.rs")).is_some());
    }

    #[test]
    fn an_export_with_an_escaping_link_is_refused_before_it_is_copied() {
        let root = std::env::temp_dir().join(format!("exec-review-links-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/util.rs"), "fn util() {}\n").unwrap();

        let safe = entry("src/link.rs", "120000", 8);
        std::os::unix::fs::symlink("util.rs", root.join("src/link.rs")).unwrap();
        assert!(verify_symlinks(&root, std::slice::from_ref(&safe)).is_ok());

        let escaping = entry("src/escape", "120000", 16);
        std::os::unix::fs::symlink("../../../etc", root.join("src/escape")).unwrap();
        assert_eq!(
            verify_symlinks(&root, &[safe.clone(), escaping]),
            Err(CaptureRefusal::UnsafeSymlink)
        );

        let absolute = entry("src/absolute", "120000", 16);
        std::os::unix::fs::symlink("/etc/hosts", root.join("src/absolute")).unwrap();
        assert_eq!(
            verify_symlinks(&root, &[absolute]),
            Err(CaptureRefusal::UnsafeSymlink)
        );

        // A tree that claims a link where the export has none is a shape this
        // code does not understand, so it refuses rather than guessing.
        assert_eq!(
            verify_symlinks(&root, &[entry("src/missing", "120000", 4)]),
            Err(CaptureRefusal::UnsafeSymlink)
        );

        // A regular file is not inspected at all, however it is named.
        assert!(verify_symlinks(&root, &[entry("src/util.rs", "100644", 13)]).is_ok());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn input_budgets_are_checked_from_object_sizes_before_anything_is_written() {
        let ordinary = vec![entry("a.rs", "100644", 1024), entry("b.rs", "100644", 2048)];
        assert_eq!(enforce_input_budgets(&ordinary, 2, 1), Ok(3072));
        // Three reviewers materialize three logical copies of the same input.
        assert_eq!(enforce_input_budgets(&ordinary, 2, 3), Ok(9216));

        assert_eq!(
            enforce_input_budgets(&ordinary, budget::CHANGED_PATHS + 1, 1),
            Err(CaptureRefusal::InputTooLarge)
        );
        assert_eq!(
            enforce_input_budgets(&[entry("huge.bin", "100644", budget::FILE_BYTES + 1)], 1, 1),
            Err(CaptureRefusal::InputTooLarge),
            "one oversized file is refused even when the total would fit"
        );

        // A source tree at the per-run ceiling, built from files that each fit.
        let at_ceiling: Vec<TreeEntry> = (0..16)
            .map(|index| entry(&format!("big-{index}.bin"), "100644", 32 * 1024 * 1024))
            .collect();
        assert_eq!(
            enforce_input_budgets(&at_ceiling, 1, 1),
            Ok(budget::SOURCE_BYTES)
        );
        assert_eq!(
            enforce_input_budgets(
                &[at_ceiling.as_slice(), &[entry("one-more.rs", "100644", 1)]].concat(),
                1,
                1
            ),
            Err(CaptureRefusal::InputTooLarge)
        );

        // The batch ceiling is currently implied rather than independent: it is
        // exactly the per-run ceiling times the reviewer cap, so no input that
        // passes the first two checks can fail it. The assertion states that
        // relationship, and the check is retained so that raising either number
        // without revisiting the other cannot silently triple a person's disk
        // use. This is the case that engages it.
        assert_eq!(
            budget::SOURCE_BYTES * super::super::MAX_REVIEWERS as u64,
            budget::BATCH_BYTES,
            "if these diverge, the batch ceiling stops being a restatement and \
             the comment above must be revisited"
        );
        assert_eq!(
            enforce_input_budgets(&at_ceiling, 1, super::super::MAX_REVIEWERS as u64 + 1),
            Err(CaptureRefusal::InputTooLarge)
        );

        // Sizes are summed with saturation, so a malformed listing cannot wrap
        // around into a small number that passes.
        assert_eq!(
            enforce_input_budgets(&[entry("x", "100644", u64::MAX)], 1, 1),
            Err(CaptureRefusal::InputTooLarge)
        );
    }

    #[test]
    fn every_refusal_names_a_code_from_the_closed_review_vocabulary() {
        for refusal in [
            CaptureRefusal::SecretPathsUnconfirmed,
            CaptureRefusal::InputChanged,
            CaptureRefusal::InputTooLarge,
            CaptureRefusal::DiskLimit,
            CaptureRefusal::BaseUnavailable,
            CaptureRefusal::UnsafeSymlink,
            CaptureRefusal::UnsupportedSubmodule,
            CaptureRefusal::Failed,
        ] {
            assert!(refusal.reason_code().starts_with("review_"));
        }
        // An unstable capture and a conflicting batch pin are the same problem
        // to a person: what they asked to review moved.
        assert_eq!(
            CaptureRefusal::from(ReviewCaptureError::Unstable),
            CaptureRefusal::InputChanged
        );
        assert_eq!(
            CaptureRefusal::from(ReviewCaptureError::BaseUnavailable),
            CaptureRefusal::BaseUnavailable
        );
        // A Git message can name a path or quote repository content, so it is
        // flattened rather than forwarded.
        assert_eq!(
            CaptureRefusal::from(ReviewCaptureError::Git(
                crate::reliability::ServiceError::new(
                    "whatever",
                    "/Users/someone/secret-project",
                    true,
                )
            )),
            CaptureRefusal::Failed
        );
    }

    #[test]
    fn an_orphaned_export_is_erased_but_live_work_and_scratch_are_left_alone() {
        let root = std::env::temp_dir().join(format!("exec-review-sweep-{}", uuid::Uuid::new_v4()));
        let roots = PrivateRoots::from_app_data(&root);
        std::fs::create_dir_all(roots.review_cache.join("batch_orphan/runs/run_a/source")).unwrap();
        std::fs::create_dir_all(roots.review_cache.join("batch_live/runs/run_a/source")).unwrap();
        let scratch = scratch_directory(&roots, "epoch-current");
        std::fs::create_dir_all(&scratch).unwrap();
        std::fs::write(scratch.join("index-1"), b"in use").unwrap();
        // Scratch from a process that died mid-check has no reader left.
        let abandoned = scratch_directory(&roots, "epoch-previous");
        std::fs::create_dir_all(&abandoned).unwrap();
        std::fs::write(abandoned.join("index-1"), b"abandoned").unwrap();
        // Read-only inputs must not survive as an undeletable directory.
        let guarded = roots
            .review_cache
            .join("batch_orphan/runs/run_a/review-input.json");
        write_read_only(&guarded, b"{}").unwrap();

        let live: HashSet<String> = ["batch_live".to_string()].into_iter().collect();
        discard_orphaned_exports(&roots, &live, "epoch-current");

        assert!(
            !roots.review_cache.join("batch_orphan").exists(),
            "a copy of someone's source with no reviewer left must not survive a restart"
        );
        assert!(roots.review_cache.join("batch_live").exists());
        assert!(
            scratch.join("index-1").exists(),
            "a temporary index in use must not be swept out from under its reader"
        );
        assert!(
            !abandoned.exists(),
            "a temporary index from a dead process epoch must not accumulate"
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn the_review_ref_is_a_private_namespace_that_is_never_a_branch_or_tag() {
        let name = review_ref_name("batch_7ac90f1");
        assert_eq!(name, "refs/exec/reviews/batch_7ac90f1");
        assert!(!name.starts_with("refs/heads/"));
        assert!(!name.starts_with("refs/tags/"));
        assert!(!name.starts_with("refs/remotes/"));
    }

    /// A repository on a task branch, built with plain `git` so this suite does
    /// not depend on another module's test helpers.
    struct Fixture {
        worktree: PathBuf,
        home: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let home =
                std::env::temp_dir().join(format!("exec-review-e2e-{}", uuid::Uuid::new_v4()));
            let worktree = home.join("source-repository");
            std::fs::create_dir_all(&worktree).unwrap();
            let fixture = Self { worktree, home };
            fixture.git(&["init", "-q"]);
            fixture.git(&["config", "user.email", "review-tests@exec.local"]);
            fixture.git(&["config", "user.name", "Exec Review Tests"]);
            fixture.write(".gitignore", "node_modules/\n");
            fixture.write("src/base.rs", "fn base() {}\n");
            fixture.git(&["add", "."]);
            fixture.git(&["commit", "-qm", "base"]);
            fixture.git(&["branch", "-M", "main"]);
            fixture.git(&["checkout", "-qb", "task"]);
            fixture
        }

        fn git(&self, args: &[&str]) {
            let status = std::process::Command::new("git")
                .arg("-C")
                .arg(&self.worktree)
                .args(args)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?}");
        }

        fn write(&self, path: &str, contents: &str) {
            let path = self.worktree.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, contents).unwrap();
        }

        fn roots(&self) -> PrivateRoots {
            PrivateRoots::from_app_data(&self.home)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            relax_permissions(&self.home);
            let _ = std::fs::remove_dir_all(&self.home);
        }
    }

    /// The whole promise of this module, end to end: every reviewer gets its own
    /// complete copy of the captured content, a patch, bounded metadata, and
    /// nothing that points back at the repository.
    #[tokio::test]
    async fn each_reviewer_receives_an_independent_export_with_no_repository_pointer() {
        let fixture = Fixture::new();
        let roots = fixture.roots();
        fixture.write("src/base.rs", "fn base() { /* changed */ }\n");
        fixture.write("src/added.rs", "fn added() {}\n");
        fixture.write("node_modules/dependency.js", "module.exports = 1;\n");

        let runs = vec![
            "run_a".to_string(),
            "run_b".to_string(),
            "run_c".to_string(),
        ];
        // Carried forward so a reviewer can check whether an earlier finding was
        // actually fixed rather than assuming the new code is clean.
        let previous = PreviousReview {
            schema_version: 1,
            reviewed_tree_oid: "0".repeat(40),
            findings: vec![PriorFinding {
                path: Some("src/base.rs".to_string()),
                start_line: Some(1),
                end_line: None,
                severity: "high".to_string(),
                title: "base never validates its input".to_string(),
                body: "Impact: bad input reaches the caller.".to_string(),
            }],
        };
        let prepared = prepare_workspace_review(
            WorkspaceReviewCaptureRequest {
                worktree: &fixture.worktree,
                base_branch: "main",
                roots: &roots,
                batch_id: "batch_e2e",
                run_ids: &runs,
                live_batches: &HashSet::new(),
                previous: Some(&previous),
            },
            |_| Ok(()),
        )
        .await
        .expect("prepare");

        assert_eq!(prepared.changed_file_count, 2);
        assert_eq!(
            prepared.changed_paths,
            ["src/added.rs".to_string(), "src/base.rs".to_string()]
                .into_iter()
                .collect::<HashSet<_>>()
        );

        for run_id in &runs {
            let source = run_source_directory(&prepared.paths, run_id);
            assert_eq!(
                std::fs::read_to_string(source.join("src/base.rs")).unwrap(),
                "fn base() { /* changed */ }\n",
                "{run_id} must receive the captured content"
            );
            assert!(source.join("src/added.rs").exists());
            assert!(
                !source.join("node_modules").exists(),
                "an ignored dependency directory is not source and is never shared"
            );
            assert!(!source.join(".git").exists());

            let run = prepared.paths.run(run_id);
            let patch = std::fs::read_to_string(run.join(PATCH_FILE)).unwrap();
            assert!(patch.contains("src/added.rs"));
            let metadata = std::fs::read_to_string(run.join(METADATA_FILE)).unwrap();
            assert!(metadata.contains(&prepared.tree_oid));

            // Every reviewer sees the same previous review, or their answers
            // about it cannot be compared.
            let carried = std::fs::read_to_string(run.join(PREVIOUS_FINDINGS_FILE))
                .expect("previous findings travel with each export");
            assert!(carried.contains("base never validates its input"));
            assert!(
                std::fs::metadata(run.join(PREVIOUS_FINDINGS_FILE))
                    .unwrap()
                    .permissions()
                    .readonly(),
                "{run_id} could edit the previous review it was given"
            );

            // Nothing handed to a reviewer may name the source repository or
            // the worktree it came from.
            let worktree = fixture.worktree.to_string_lossy().to_string();
            for document in [&patch, &metadata] {
                assert!(
                    !document.contains(&worktree),
                    "{run_id} was handed an absolute source path"
                );
                assert!(!document.contains("source-repository"));
            }
            assert!(
                std::fs::metadata(run.join(METADATA_FILE))
                    .unwrap()
                    .permissions()
                    .readonly(),
                "review input is meant to be read, not edited"
            );
        }

        // Scratch writes by one reviewer must not reach another's source.
        let scratch = run_source_directory(&prepared.paths, "run_a").join("src/base.rs");
        std::fs::write(&scratch, "fn base() { /* reviewer a scribbled */ }\n").unwrap();
        assert_eq!(
            std::fs::read_to_string(
                run_source_directory(&prepared.paths, "run_b").join("src/base.rs")
            )
            .unwrap(),
            "fn base() { /* changed */ }\n",
            "reviewers must not be able to influence each other through shared bytes"
        );

        // The temporary index named every captured path; it does not outlive
        // the capture that needed it.
        assert!(!prepared.paths.indexes.exists());

        // The tree is pinned for the batch's lifetime, so garbage collection
        // cannot remove the object a running review describes.
        assert_eq!(
            git::resolve_ref(&fixture.worktree, &review_ref_name("batch_e2e")).await,
            Ok(Some(prepared.tree_oid.clone())),
        );

        let released = discard_workspace_review(
            Some(&fixture.worktree),
            &roots,
            "batch_e2e",
            Some(&prepared.tree_oid),
        )
        .await;
        assert!(released, "cleanup reports what actually happened");
        assert!(!prepared.paths.root.exists(), "cleanup removes the batch");
        assert_eq!(
            git::resolve_ref(&fixture.worktree, &review_ref_name("batch_e2e")).await,
            Ok(None),
            "a pin left in someone's repository is a ref nothing remembers creating"
        );

        // Erasing a batch that is already gone is success, not a second
        // deletion: recovery calls this on rows whose work finished long ago.
        assert!(
            discard_workspace_review(
                Some(&fixture.worktree),
                &roots,
                "batch_e2e",
                Some(&prepared.tree_oid),
            )
            .await
        );
    }

    #[tokio::test]
    async fn a_tree_is_never_pinned_before_its_cleanup_identity_is_durable() {
        let fixture = Fixture::new();
        let roots = fixture.roots();
        fixture.write("src/base.rs", "fn base() { /* changed */ }\n");

        let refusal = prepare_workspace_review(
            WorkspaceReviewCaptureRequest {
                worktree: &fixture.worktree,
                base_branch: "main",
                roots: &roots,
                batch_id: "batch_no_cleanup_identity",
                run_ids: &["run_a".to_string()],
                live_batches: &HashSet::new(),
                previous: None,
            },
            |_| Err(CaptureRefusal::Failed),
        )
        .await
        .expect_err("a capture must stop before pinning if journaling fails");

        assert_eq!(refusal, CaptureRefusal::Failed);
        assert_eq!(
            git::resolve_ref(
                &fixture.worktree,
                &review_ref_name("batch_no_cleanup_identity")
            )
            .await,
            Ok(None),
            "a ref must not exist without the exact object its cleanup expects"
        );
        assert!(
            discard_workspace_review(
                Some(&fixture.worktree),
                &roots,
                "batch_no_cleanup_identity",
                None,
            )
            .await
        );
    }

    #[tokio::test]
    async fn cleanup_without_its_repository_remains_a_durable_obligation() {
        let fixture = Fixture::new();
        let roots = fixture.roots();
        fixture.write("src/base.rs", "fn base() { /* changed */ }\n");
        let prepared = prepare_workspace_review(
            WorkspaceReviewCaptureRequest {
                worktree: &fixture.worktree,
                base_branch: "main",
                roots: &roots,
                batch_id: "batch_missing_worktree",
                run_ids: &["run_a".to_string()],
                live_batches: &HashSet::new(),
                previous: None,
            },
            |_| Ok(()),
        )
        .await
        .expect("prepare");

        assert!(
            !discard_workspace_review(
                None,
                &roots,
                "batch_missing_worktree",
                Some(&prepared.tree_oid),
            )
            .await,
            "without the worktree cleanup cannot prove the private ref is gone"
        );
        assert_eq!(
            git::resolve_ref(
                &fixture.worktree,
                &review_ref_name("batch_missing_worktree")
            )
            .await,
            Ok(Some(prepared.tree_oid.clone()))
        );
        assert!(
            discard_workspace_review(
                Some(&fixture.worktree),
                &roots,
                "batch_missing_worktree",
                Some(&prepared.tree_oid),
            )
            .await
        );
    }

    /// A refusal can occur after pinning, so the coordinator's persisted
    /// cleanup path must leave the repository exactly as it found it.
    #[tokio::test]
    async fn a_refused_preparation_leaves_no_pin_and_no_export() {
        let fixture = Fixture::new();
        let roots = fixture.roots();
        fixture.write("src/base.rs", "fn base() { /* changed */ }\n");
        // An absolute link is refused after the export, which is after the pin.
        std::os::unix::fs::symlink("/etc/hosts", fixture.worktree.join("src/escape")).unwrap();
        fixture.git(&["add", "-A"]);

        let refusal = prepare_workspace_review(
            WorkspaceReviewCaptureRequest {
                worktree: &fixture.worktree,
                base_branch: "main",
                roots: &roots,
                batch_id: "batch_refused",
                run_ids: &["run_a".to_string()],
                live_batches: &HashSet::new(),
                previous: None,
            },
            |_| Ok(()),
        )
        .await
        .expect_err("an escaping link must be refused");
        assert_eq!(refusal, CaptureRefusal::UnsafeSymlink);
        assert!(
            discard_workspace_review(Some(&fixture.worktree), &roots, "batch_refused", None,).await,
            "the owner must be able to erase a capture that failed before reporting its tree"
        );

        assert_eq!(
            git::resolve_ref(&fixture.worktree, &review_ref_name("batch_refused")).await,
            Ok(None),
            "a refused batch must not leave a ref behind in the person's repository"
        );
        let paths = allocate_review_batch_paths(&roots, "batch_refused");
        assert!(
            !paths.root.exists(),
            "a half-prepared export is not something anyone may keep"
        );
    }

    /// A source-only export cannot truthfully provide a submodule's content, so
    /// admission refuses instead of handing over an empty directory.
    #[tokio::test]
    async fn a_changed_submodule_is_refused_before_any_reviewer_starts() {
        let fixture = Fixture::new();
        let roots = fixture.roots();

        // A real nested repository, because a gitlink whose directory is absent
        // is treated as a deletion by `git add -A` and would never reach the
        // captured tree. No network or `git submodule add` is needed.
        let nested = fixture.worktree.join("vendor/sub");
        std::fs::create_dir_all(&nested).unwrap();
        for args in [
            vec!["init", "-q"],
            vec!["config", "user.email", "review-tests@exec.local"],
            vec!["config", "user.name", "Exec Review Tests"],
        ] {
            assert!(std::process::Command::new("git")
                .arg("-C")
                .arg(&nested)
                .args(&args)
                .status()
                .unwrap()
                .success());
        }
        std::fs::write(nested.join("lib.rs"), "fn nested() {}\n").unwrap();
        assert!(std::process::Command::new("git")
            .arg("-C")
            .arg(&nested)
            .args(["add", "."])
            .status()
            .unwrap()
            .success());
        assert!(std::process::Command::new("git")
            .arg("-C")
            .arg(&nested)
            .args(["commit", "-qm", "nested"])
            .status()
            .unwrap()
            .success());
        fixture.git(&["add", "vendor/sub"]);
        fixture.git(&["commit", "-qm", "add submodule"]);

        let refusal = prepare_workspace_review(
            WorkspaceReviewCaptureRequest {
                worktree: &fixture.worktree,
                base_branch: "main",
                roots: &roots,
                batch_id: "batch_submodule",
                run_ids: &["run_a".to_string()],
                live_batches: &HashSet::new(),
                previous: None,
            },
            |_| Ok(()),
        )
        .await
        .expect_err("a changed submodule must be refused");
        assert_eq!(refusal, CaptureRefusal::UnsupportedSubmodule);
        assert_eq!(refusal.reason_code(), "review_unsupported_submodule");

        // Nothing was exported, so there is nothing to clean up and no reviewer
        // was ever handed a partial input.
        let paths = allocate_review_batch_paths(&roots, "batch_submodule");
        assert!(!paths.run("run_a").exists());
    }

    #[test]
    fn reclaiming_space_never_evicts_a_batch_a_reviewer_is_reading() {
        let root = std::env::temp_dir().join(format!("exec-review-disk-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("batch_live")).unwrap();
        std::fs::write(root.join("batch_live/source.rs"), vec![b'x'; 4096]).unwrap();
        std::fs::create_dir_all(root.join("batch_done")).unwrap();
        std::fs::write(root.join("batch_done/source.rs"), vec![b'x'; 4096]).unwrap();

        let live: HashSet<String> = ["batch_live".to_string()].into_iter().collect();

        // Nothing to reclaim: the root is nowhere near its ceiling.
        assert!(reclaim_space(&root, &live, 1024).is_ok());
        assert!(root.join("batch_done").exists());

        // A request larger than the whole ceiling can never be satisfied, and
        // must not destroy anything while discovering that.
        assert_eq!(
            reclaim_space(&root, &live, budget::ROOT_BYTES + 1),
            Err(CaptureRefusal::DiskLimit)
        );
        assert!(root.join("batch_done").exists());
        assert!(root.join("batch_live").exists());

        // Under pressure the finished batch is evicted and the request fits.
        assert_eq!(
            reclaim_space(&root, &live, budget::ROOT_BYTES - 4096),
            Ok(())
        );
        assert!(
            !root.join("batch_done").exists(),
            "a finished batch is reclaimable"
        );
        assert!(
            root.join("batch_live").exists(),
            "a running reviewer's source must never be pulled out from under it"
        );
        assert_eq!(managed_bytes(&root), 4096);

        // With only the live batch left there is nothing further to reclaim.
        // Admission fails before a reviewer starts rather than evicting the
        // source another reviewer is reading at that moment.
        assert_eq!(
            reclaim_space(&root, &live, budget::ROOT_BYTES),
            Err(CaptureRefusal::DiskLimit)
        );
        assert!(root.join("batch_live").exists());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
