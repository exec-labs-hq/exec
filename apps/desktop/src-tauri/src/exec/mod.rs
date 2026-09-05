//! The `.exec/` disk projector: disk is the authoritative content store.
//!
//! Confirm is disk-FIRST, then index. A publish writes an immutable revision
//! directory, atomically swaps a tiny `current.json` pointer at it, materializes
//! the mutable progress area, and only then asks the cloud to index the snapshot
//! it can already read on disk. If indexing fails the bytes are still correct on
//! disk, and `exec_reindex` retries idempotently (the server dedupes by the
//! client-reserved revision id) without ever writing a second revision.
//!
//! Reliability rules honored here:
//! - The revision directory is IMMUTABLE. Reconfirm writes a NEW revision and
//!   swaps the pointer; a rename over a non-empty directory (not atomic on APFS)
//!   never happens.
//! - The pointer swap is a rename over a small regular file, which IS atomic.
//! - Task check-offs live in the separate MUTABLE progress area, so they are
//!   never part of the hashed snapshot and never look like plan drift.
//! - Every renderer-supplied path is validated against the user's registered
//!   repository roots, so a plan can never write outside a real worktree.

pub mod current_task;

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::AppHandle;
use uuid::Uuid;

use crate::auth::AuthService;
use crate::cloud_api::plans::{
    confirm_plan, ingest_ai_review, observe_task, AIReviewCommentPayload,
};
use crate::fs::ensure_registered_path;
use crate::git::{observe_plan_git_propagation, PlanGitPropagationObservation};
use crate::reliability::ServiceError;
use crate::store::{LocalPlanRevision, PlanImplementationWorktreeClaimError, Store, Thread};

const MAX_DOCUMENTS: usize = 512;
const MAX_LOGICAL_PATH_BYTES: usize = 512;
const MAX_BODY_BYTES: usize = 65_536;
const MAX_AI_REVIEW_BYTES: u64 = 256 * 1024;
const MAX_AI_REVIEW_COMMENTS: usize = 200;
const MAX_EXEC_GITIGNORE_BYTES: u64 = 64 * 1024;
const IMPLEMENTATION_SNAPSHOT_IGNORE_RULE: &str = "plans/*/implementation-snapshots/";
const EXEC_CONFIG: &str = "{\n  \"schemaVersion\": 2\n}\n";
const EXEC_README: &str = "# Exec plan workspace\n\nWork on the mutable `plans/<slug>/plan.md` draft.\nConfirm creates an immutable revision.\nImplementation snapshots are local worktree context and are ignored by Git.\nTask progress belongs in `plans/<slug>/progress/tasks/`, never in a revision.\nUse the stable `<!-- exec:task=<id> -->` marker in every task progress file.\nHuman review lives in `plans/<slug>/notes.md`, which Exec generates from the plan's comment threads.\n";
const MANAGED_BLOCK_START: &str = "<!-- BEGIN EXEC (managed) -->";
const MANAGED_BLOCK_END: &str = "<!-- END EXEC (managed) -->";
const MANAGED_BLOCK: &str = "<!-- BEGIN EXEC (managed) -->\n## Exec plan files\n\nPlan drafts live in `.exec/plans/<slug>/plan.md`.\nRead `.exec/plans/<slug>/notes.md` for the team's review comments on that plan; `plan.md` is the spec, notes.md is the conversation about it.\nNever edit `.exec/plans/<slug>/notes.md`: Exec regenerates it and your edits are overwritten.\nDo not edit immutable files under `.exec/plans/<slug>/revisions/` or local implementation snapshots under `.exec/plans/<slug>/implementation-snapshots/`.\nImplementation snapshots are ignored by Git and are removed when their implementation worktree is archived.\nRecord task completion only in `.exec/plans/<slug>/progress/tasks/` and preserve each `exec:task` marker.\n<!-- END EXEC (managed) -->";

// --- request/response shapes -------------------------------------------------

/// One immutable document in the snapshot (plan.md, a PRD, or a task definition).
#[derive(Debug, Clone, Deserialize)]
pub struct PublishDocument {
    pub logical_path: String,
    pub kind: String,
    #[serde(default)]
    pub exec_task_id: Option<String>,
    pub body: String,
}

/// One implementation/verification checklist item mirrored to the index.
#[derive(Debug, Clone, Deserialize)]
pub struct PublishSubPlan {
    pub exec_task_id: String,
    pub title: String,
    pub position: i32,
    pub kind: String,
}

/// The disk facts a publish produced, plus whether the index accepted them.
#[derive(Debug, Clone, Serialize)]
pub struct PublishResult {
    pub plan_revision_id: String,
    pub aggregate_digest: String,
    pub tree_hash: String,
    pub indexed: bool,
    /// Present when the disk write succeeded but indexing did not; the caller can
    /// retry `exec_reindex` without republishing.
    pub index_error: Option<String>,
}

/// The current digest returned after a guarded local draft save.
///
/// A draft lives only in the worktree until Confirm publishes an immutable
/// revision. The caller must present the digest it originally read so an agent
/// or a second editor cannot silently overwrite a newer local edit.
#[derive(Debug, Clone, Serialize)]
pub struct WorkingPlanResult {
    pub digest: String,
}

/// A mutable draft read from the root-level plan area.
#[derive(Debug, Clone, Serialize)]
pub struct WorkingPlanReadResult {
    pub body: Option<String>,
    pub digest: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScaffoldResult {
    pub changed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlanContentDriftResult {
    pub confirmed: bool,
    pub content_drift: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AIReviewPreparation {
    pub relative_path: String,
    pub plan_revision_id: String,
    pub plan_digest: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AIProposalResult {
    pub body: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlanWorktreeBindingResult {
    pub plan_id: String,
    pub slug: Option<String>,
    pub thread_id: String,
    pub worktree_path: String,
}

/// A plan directory found checked out in a repository worktree.
///
/// This is what the workspace is demonstrably about, independent of whether a
/// device-local binding row happens to exist for it. `plan_id` is present only
/// when the checkout carries a revision manifest; otherwise the renderer
/// resolves the plan by `slug` against the plan index it already holds.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreePlanResult {
    pub thread_id: String,
    pub worktree_path: String,
    pub slug: String,
    pub plan_id: Option<String>,
}

/// The device-local implementation workspace for one plan. The cloud never
/// receives this machine path or thread identity.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanImplementationWorktreeResult {
    pub plan_id: String,
    pub thread_id: String,
    pub worktree_path: String,
    pub confirmed_plan_revision_id: String,
}

#[derive(Debug, Clone)]
struct RecoveredBinding {
    plan_id: String,
    slug: String,
    thread_id: String,
    worktree_path: String,
}

#[derive(Debug, Clone)]
struct PreparedDoc {
    logical_path: String,
    kind: String,
    exec_task_id: Option<String>,
    body: String,
    digest: String,
}

#[derive(Serialize, Deserialize)]
struct ManifestMember {
    #[serde(rename = "logicalPath")]
    logical_path: String,
    kind: String,
    #[serde(rename = "execTaskId")]
    exec_task_id: Option<String>,
    digest: String,
}

#[derive(Serialize, Deserialize)]
struct ManifestSubPlan {
    #[serde(rename = "execTaskId")]
    exec_task_id: String,
    title: String,
    position: i32,
    kind: String,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    #[serde(rename = "planId")]
    plan_id: String,
    #[serde(rename = "planRevisionId")]
    plan_revision_id: String,
    slug: String,
    #[serde(rename = "aggregateDigest")]
    aggregate_digest: String,
    #[serde(rename = "treeHash")]
    tree_hash: String,
    members: Vec<ManifestMember>,
    #[serde(rename = "subPlans")]
    sub_plans: Vec<ManifestSubPlan>,
}

// --- errors ------------------------------------------------------------------

pub(super) fn auth_error() -> ServiceError {
    ServiceError::new("authentication_required", "Sign in to continue.", false)
}
fn path_error() -> ServiceError {
    ServiceError::new(
        "permission_denied",
        "That location is outside a registered repository.",
        false,
    )
}
pub(super) fn invalid_request() -> ServiceError {
    ServiceError::new("invalid_request", "That plan could not be written.", false)
}
pub(super) fn disk_error() -> ServiceError {
    ServiceError::new(
        "exec_write_failed",
        "Couldn't save the plan to disk. Try again.",
        true,
    )
}

// --- helpers -----------------------------------------------------------------

fn to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub(super) fn digest_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    to_hex(&hasher.finalize())
}

/// A slug that only ever forms one path segment.
pub(super) fn valid_slug(slug: &str) -> bool {
    !slug.is_empty()
        && slug.len() <= 200
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// A logical path that stays a relative, forward-only path under the revision
/// directory. Rejects absolute paths, `..`, and anything but safe segments.
fn valid_logical_path(path: &str) -> bool {
    if path.is_empty() || path.len() > MAX_LOGICAL_PATH_BYTES || path.starts_with('/') {
        return false;
    }
    let mut segments = 0;
    for component in Path::new(path).components() {
        match component {
            Component::Normal(part) => {
                segments += 1;
                let ok = part
                    .to_str()
                    .map(|s| {
                        !s.is_empty()
                            && s.chars().all(|c| {
                                c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-'
                            })
                    })
                    .unwrap_or(false);
                if !ok {
                    return false;
                }
            }
            _ => return false, // RootDir, CurDir, ParentDir, Prefix all rejected
        }
    }
    segments > 0
}

fn fsync_dir(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

fn write_file_synced(path: &Path, contents: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = File::create(path)?;
    file.write_all(contents)?;
    file.sync_all()
}

/// Atomically replace one regular file and make the replacement durable before
/// reporting success. The unique sibling staging name avoids collisions between
/// independent windows scaffolding the same repository.
pub(super) fn replace_file_atomic(path: &Path, contents: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no parent"))?;
    fs::create_dir_all(parent)?;
    let temporary = parent.join(format!(".exec-{}.tmp", Uuid::new_v4()));
    let result = (|| -> io::Result<()> {
        write_file_synced(&temporary, contents)?;
        fs::rename(&temporary, path)?;
        fsync_dir(parent)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

/// Atomically point `current.json` at a revision: write a temp file, fsync it,
/// rename over the pointer (atomic for a regular file), then fsync the dir.
fn write_pointer_atomic(base: &Path, plan_revision_id: &str) -> io::Result<()> {
    let payload = serde_json::json!({ "planRevisionId": plan_revision_id }).to_string();
    let tmp = base.join("current.json.tmp");
    let final_path = base.join("current.json");
    {
        let mut file = File::create(&tmp)?;
        file.write_all(payload.as_bytes())?;
        file.sync_all()?;
    }
    fs::rename(&tmp, &final_path)?;
    fsync_dir(base)
}

fn materialized_plan_path(root: &Path, slug: &str) -> PathBuf {
    root.join(".exec").join("plans").join(slug).join("plan.md")
}

/// Keep purely local run state out of Git status and code review.
///
/// `.exec` itself remains trackable: the plan draft, revision, task-progress,
/// and comment contracts are user-visible project data. Only per-worktree
/// admission inputs are ignored - the snapshot copies, which disappear when
/// their implementation worktree is archived, and the agent's current-task
/// declaration, which is ephemeral for the length of one run.
///
/// Appends `rule` to `.exec/.gitignore` if it is not already there. Idempotent,
/// and durable before it reports success. Returns whether it changed anything.
///
/// Takes the worktree root, not `.exec`, and resolves the directory itself. A
/// caller passing `root.join(".exec")` would hand this a lexical path, and a
/// symlink at `.exec` would then place the ignore file - and everything else the
/// caller went on to write - outside the repository the user registered.
pub(super) fn ensure_ignore_rule(root: &Path, rule: &str) -> io::Result<bool> {
    let exec_root = resolve_exec_directory(
        root,
        &[".exec"],
        true,
        "the Exec directory is not a directory inside the worktree",
    )?;
    let exec_root = exec_root.as_path();
    let path = exec_root.join(".gitignore");
    let existing = match read_bounded(&path, MAX_EXEC_GITIGNORE_BYTES) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)?;
            file.write_all(format!("{rule}\n").as_bytes())?;
            file.sync_all()?;
            fsync_dir(exec_root)?;
            return Ok(true);
        }
        Err(error) => return Err(error),
    };
    let text = std::str::from_utf8(&existing).map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "Exec ignore file is not valid text",
        )
    })?;
    if text.lines().any(|line| line.trim() == rule) {
        return Ok(false);
    }
    let mut file = OpenOptions::new().append(true).open(&path)?;
    if !existing.is_empty() && !existing.ends_with(b"\n") {
        file.write_all(b"\n")?;
    }
    file.write_all(format!("{rule}\n").as_bytes())?;
    file.sync_all()?;
    fsync_dir(exec_root)?;
    Ok(true)
}

/// Walk one Exec-owned directory path, inspecting each component as it goes.
///
/// `fs::create_dir_all` and any lexically built `PathBuf` will happily follow a
/// symlink that an untrusted writer planted mid-path, which would put an Exec
/// write outside the worktree the user registered. So each level is created (or
/// merely opened, when `create` is false) and stat'd on its own, and the
/// assembled path is compared against its canonical form to catch a link that
/// appeared between two steps.
///
/// Every caller must pass slug-like segments that have already been validated as
/// single path components.
pub(super) fn resolve_exec_directory(
    root: &Path,
    segments: &[&str],
    create: bool,
    purpose: &'static str,
) -> io::Result<PathBuf> {
    let mut directory = fs::canonicalize(root)?;
    for segment in segments {
        let next = directory.join(segment);
        if create {
            match fs::create_dir(&next) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        let metadata = fs::symlink_metadata(&next)?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, purpose));
        }
        directory = next;
    }
    if fs::canonicalize(&directory)? != directory {
        return Err(io::Error::new(io::ErrorKind::InvalidData, purpose));
    }
    Ok(directory)
}

fn implementation_snapshot_dir(
    root: &Path,
    slug: &str,
    plan_revision_id: &str,
) -> io::Result<PathBuf> {
    resolve_exec_directory(
        root,
        &[
            ".exec",
            "plans",
            slug,
            "implementation-snapshots",
            plan_revision_id,
        ],
        true,
        "implementation snapshot location is not a directory inside the worktree",
    )
}

/// Materialize one revision-keyed implementation snapshot without ever
/// replacing an existing file. Repeated Run attempts are intentionally
/// idempotent only when they prove the existing bytes match exactly.
fn materialize_implementation_snapshot(
    root: &Path,
    slug: &str,
    plan_revision_id: &str,
    body: &str,
) -> Result<(), ServiceError> {
    if body.len() > MAX_BODY_BYTES {
        return Err(invalid_request());
    }
    let directory =
        implementation_snapshot_dir(root, slug, plan_revision_id).map_err(|_| disk_error())?;
    ensure_ignore_rule(root, IMPLEMENTATION_SNAPSHOT_IGNORE_RULE).map_err(|_| disk_error())?;
    let path = directory.join("plan.md");
    match read_bounded(&path, MAX_BODY_BYTES as u64) {
        Ok(existing) => {
            if existing == body.as_bytes() {
                return Ok(());
            }
            return Err(ServiceError::new(
                "conflict",
                "The implementation snapshot differs from the confirmed plan. Review the workspace before running it again.",
                false,
            ));
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) if error.kind() == io::ErrorKind::InvalidData => return Err(invalid_request()),
        Err(_) => return Err(disk_error()),
    }

    // Link the fully synced temporary file into place instead of renaming over
    // the destination. `hard_link` is create-only, so a concurrent caller can
    // only win with byte-identical content and can never be silently replaced.
    let temporary = directory.join(format!(".implementation-plan-{}.tmp", Uuid::new_v4()));
    write_file_synced(&temporary, body.as_bytes()).map_err(|_| disk_error())?;
    let materialized = match fs::hard_link(&temporary, &path) {
        Ok(()) => fsync_dir(&directory).map_err(|_| disk_error()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            match read_bounded(&path, MAX_BODY_BYTES as u64) {
                Ok(existing) if existing == body.as_bytes() => Ok(()),
                Ok(_) => Err(ServiceError::new(
                    "conflict",
                    "The implementation snapshot differs from the confirmed plan. Review the workspace before running it again.",
                    false,
                )),
                Err(error) if error.kind() == io::ErrorKind::InvalidData => Err(invalid_request()),
                Err(_) => Err(disk_error()),
            }
        }
        Err(_) => Err(disk_error()),
    };
    let _ = fs::remove_file(&temporary);
    materialized
}

fn plan_notes_path(root: &Path, slug: &str) -> PathBuf {
    root.join(".exec").join("plans").join(slug).join("notes.md")
}

/// Project the plan's comment threads onto disk as `notes.md`, or remove the
/// file when the plan has no comments.
///
/// This file is generated, never merged: the API is the source of truth for
/// comments, so the whole document is replaced each time. It is deliberately
/// unbounded - a review conversation is as long as the team made it, and a
/// truncated record would be worse than none - and it is written atomically so
/// a harness reading concurrently sees the old file or the new one, never half.
///
/// An empty projection removes the file rather than committing an empty one,
/// because a plan nobody has commented on should add nothing to the repository.
fn write_plan_notes(root: &Path, slug: &str, body: &str) -> Result<(), ServiceError> {
    let path = plan_notes_path(root, slug);
    if body.is_empty() {
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(disk_error()),
        }
        return Ok(());
    }
    replace_file_atomic(&path, body.as_bytes()).map_err(|_| disk_error())
}

/// Read the materialized Run plan for a digest comparison, or `None` when absent.
///
/// A coding agent can change this file after Run, so every read remains bounded
/// at the point of reading.
fn read_working_plan_bytes(root: &Path, slug: &str) -> Result<Option<Vec<u8>>, ServiceError> {
    match read_bounded(&materialized_plan_path(root, slug), MAX_BODY_BYTES as u64) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) if error.kind() == io::ErrorKind::InvalidData => Err(invalid_request()),
        Err(_) => Err(disk_error()),
    }
}

/// Add or refresh Exec's bounded managed block without modifying surrounding
/// user-authored content. A malformed marker pair is rejected rather than
/// guessed, because guessing could delete instructions the user relies on.
fn managed_document(existing: Option<&str>) -> Result<(String, bool), ServiceError> {
    let Some(existing) = existing else {
        return Ok((format!("{MANAGED_BLOCK}\n"), true));
    };
    let start = existing
        .match_indices(MANAGED_BLOCK_START)
        .collect::<Vec<_>>();
    let end = existing
        .match_indices(MANAGED_BLOCK_END)
        .collect::<Vec<_>>();
    if start.is_empty() && end.is_empty() {
        let separator = if existing.is_empty() || existing.ends_with('\n') {
            "\n"
        } else {
            "\n\n"
        };
        return Ok((format!("{existing}{separator}{MANAGED_BLOCK}\n"), true));
    }
    if start.len() != 1 || end.len() != 1 || start[0].0 >= end[0].0 {
        return Err(ServiceError::new(
            "exec_scaffold_conflict",
            "Exec found malformed managed instructions. Fix the markers before trying again.",
            false,
        ));
    }
    let replacement_end = end[0].0 + MANAGED_BLOCK_END.len();
    let rendered = format!(
        "{}{}{}",
        &existing[..start[0].0],
        MANAGED_BLOCK,
        &existing[replacement_end..]
    );
    Ok((rendered.clone(), rendered != existing))
}

/// Create the root `.exec` contract and safely maintain agent instructions.
/// No Git command runs here and this function never commits: users see ordinary
/// working-tree changes that they can inspect and commit themselves.
pub(crate) fn scaffold_repository(root: &Path) -> Result<bool, ServiceError> {
    // Validate all managed documents before creating anything. A malformed
    // marker must be a clean no-op, not a partially scaffolded repository.
    let mut managed_updates = Vec::new();
    for filename in ["AGENTS.md", "CLAUDE.md"] {
        let path = root.join(filename);
        let existing = match fs::read_to_string(&path) {
            Ok(contents) => Some(contents),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(_) => return Err(disk_error()),
        };
        let (rendered, did_change) = managed_document(existing.as_deref())?;
        if did_change {
            managed_updates.push((path, rendered));
        }
    }

    // Only now, with every document validated, may anything appear on disk.
    //
    // Resolved rather than joined: everything below writes into this directory,
    // so a symlink at `.exec` would scaffold someone else's tree.
    let exec_root = resolve_exec_directory(
        root,
        &[".exec"],
        true,
        "the Exec directory is not a directory inside the worktree",
    )
    .map_err(|_| disk_error())?;
    fs::create_dir_all(exec_root.join("plans")).map_err(|_| disk_error())?;
    let mut changed = false;
    for (path, contents) in [
        (exec_root.join("config.json"), EXEC_CONFIG),
        (exec_root.join("README.md"), EXEC_README),
    ] {
        if !path.exists() {
            replace_file_atomic(&path, contents.as_bytes()).map_err(|_| disk_error())?;
            changed = true;
        }
    }
    for rule in [
        IMPLEMENTATION_SNAPSHOT_IGNORE_RULE,
        current_task::CURRENT_TASK_IGNORE_RULE,
    ] {
        changed |= ensure_ignore_rule(root, rule).map_err(|_| disk_error())?;
    }
    for (path, rendered) in managed_updates {
        replace_file_atomic(&path, rendered.as_bytes()).map_err(|_| disk_error())?;
        changed = true;
    }
    Ok(changed)
}

fn prepare(
    documents: Vec<PublishDocument>,
    sub_plans: &[PublishSubPlan],
) -> Result<(Vec<PreparedDoc>, String), ServiceError> {
    if documents.is_empty() || documents.len() > MAX_DOCUMENTS {
        return Err(invalid_request());
    }
    let mut prepared = Vec::with_capacity(documents.len());
    let mut paths = std::collections::HashSet::with_capacity(documents.len());
    for doc in documents {
        if !valid_logical_path(&doc.logical_path) || doc.body.len() > MAX_BODY_BYTES {
            return Err(invalid_request());
        }
        if !paths.insert(doc.logical_path.clone()) {
            return Err(invalid_request());
        }
        let is_task = doc.kind == "task";
        let has_id = doc
            .exec_task_id
            .as_deref()
            .map(|s| !s.is_empty())
            .unwrap_or(false);
        if is_task != has_id {
            return Err(invalid_request());
        }
        if !matches!(
            doc.kind.as_str(),
            "plan" | "technical_prd" | "design_prd" | "task"
        ) {
            return Err(invalid_request());
        }
        let digest = digest_hex(doc.body.as_bytes());
        prepared.push(PreparedDoc {
            logical_path: doc.logical_path,
            kind: doc.kind,
            exec_task_id: doc.exec_task_id.filter(|s| !s.is_empty()),
            body: doc.body,
            digest,
        });
    }
    // Positions and ids must be unique: write_revision names each mutable
    // progress file by position, so a duplicate would silently drop a task's
    // check-off file. Enforce it here rather than trusting the caller.
    let mut sub_ids = std::collections::HashSet::with_capacity(sub_plans.len());
    let mut sub_positions = std::collections::HashSet::with_capacity(sub_plans.len());
    for sub in sub_plans {
        if sub.exec_task_id.is_empty()
            || sub.title.is_empty()
            || !matches!(sub.kind.as_str(), "implementation" | "verification")
        {
            return Err(invalid_request());
        }
        if !sub_ids.insert(sub.exec_task_id.as_str()) || !sub_positions.insert(sub.position) {
            return Err(invalid_request());
        }
    }
    // Aggregate digest over the sorted (logical_path, digest) pairs, so the same
    // content always produces the same aggregate regardless of input order.
    let mut sorted: Vec<&PreparedDoc> = prepared.iter().collect();
    sorted.sort_by(|a, b| a.logical_path.cmp(&b.logical_path));
    let mut hasher = Sha256::new();
    for doc in sorted {
        hasher.update(doc.logical_path.as_bytes());
        hasher.update([0u8]);
        hasher.update(doc.digest.as_bytes());
        hasher.update([b'\n']);
    }
    Ok((prepared, to_hex(&hasher.finalize())))
}

/// Write the immutable revision, swap the pointer, and materialize progress.
/// This is the only function that touches disk, and it runs on a blocking
/// thread. It never mutates an existing revision directory.
#[allow(clippy::too_many_arguments)]
fn write_revision(
    root: &Path,
    slug: &str,
    plan_id: &str,
    plan_revision_id: &str,
    members: &[PreparedDoc],
    sub_plans: &[PublishSubPlan],
    aggregate_digest: &str,
    tree_hash: &str,
) -> io::Result<()> {
    let base = root.join(".exec").join("plans").join(slug);
    let revisions = base.join("revisions");
    fs::create_dir_all(&revisions)?;

    let revision_dir = revisions.join(plan_revision_id);
    if revision_dir.exists() {
        for doc in members {
            if read_bounded(&revision_dir.join(&doc.logical_path), MAX_BODY_BYTES as u64)?
                != doc.body.as_bytes()
            {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "revision bytes do not match",
                ));
            }
        }
    } else {
        // Stage into a temp dir, then atomically rename it into place.
        let staging = revisions.join(format!(".tmp-{plan_revision_id}"));
        if staging.exists() {
            fs::remove_dir_all(&staging)?;
        }
        fs::create_dir_all(&staging)?;
        for doc in members {
            write_file_synced(&staging.join(&doc.logical_path), doc.body.as_bytes())?;
        }
        let manifest = Manifest {
            plan_id: plan_id.to_string(),
            plan_revision_id: plan_revision_id.to_string(),
            slug: slug.to_string(),
            aggregate_digest: aggregate_digest.to_string(),
            tree_hash: tree_hash.to_string(),
            members: members
                .iter()
                .map(|d| ManifestMember {
                    logical_path: d.logical_path.clone(),
                    kind: d.kind.clone(),
                    exec_task_id: d.exec_task_id.clone(),
                    digest: d.digest.clone(),
                })
                .collect(),
            sub_plans: sub_plans
                .iter()
                .map(|s| ManifestSubPlan {
                    exec_task_id: s.exec_task_id.clone(),
                    title: s.title.clone(),
                    position: s.position,
                    kind: s.kind.clone(),
                })
                .collect(),
        };
        let manifest_json = serde_json::to_vec_pretty(&manifest).map_err(io::Error::other)?;
        write_file_synced(&staging.join("manifest.json"), &manifest_json)?;
        fsync_dir(&staging)?;

        fs::rename(&staging, &revision_dir)?;
        fsync_dir(&revisions)?;
    }

    let plan = members
        .iter()
        .find(|member| member.logical_path == "plan.md")
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "revision has no plan"))?;
    replace_file_atomic(&base.join("plan.md"), plan.body.as_bytes())?;

    // Materialize the MUTABLE progress area. Never overwrite an existing progress
    // file, so a reconfirm preserves any check-offs already recorded on disk.
    let progress_tasks = base.join("progress").join("tasks");
    fs::create_dir_all(&progress_tasks)?;
    for sub in sub_plans {
        let file = progress_tasks.join(format!(
            "{:02}-{}.md",
            sub.position + 1,
            sanitize_segment(&sub.exec_task_id)
        ));
        if !file.exists() {
            let line = format!(
                "- [ ] {} <!-- exec:task={} -->\n",
                sub.title, sub.exec_task_id
            );
            write_file_synced(&file, line.as_bytes())?;
        }
    }
    fsync_dir(&progress_tasks)?;

    write_pointer_atomic(&base, plan_revision_id)
}

fn sanitize_segment(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "task".to_string()
    } else {
        cleaned
    }
}

fn confirm_payload(
    plan_revision_id: &str,
    aggregate_digest: &str,
    tree_hash: &str,
    members: &[PreparedDoc],
    sub_plans: &[PublishSubPlan],
) -> serde_json::Value {
    serde_json::json!({
        "planRevisionId": plan_revision_id,
        "aggregateDigest": aggregate_digest,
        "treeHash": tree_hash,
        "members": members.iter().map(|d| serde_json::json!({
            "logicalPath": d.logical_path,
            "kind": d.kind,
            "execTaskId": d.exec_task_id.clone().unwrap_or_default(),
            "body": d.body,
            "digest": d.digest,
        })).collect::<Vec<_>>(),
        "subPlans": sub_plans.iter().map(|s| serde_json::json!({
            "execTaskId": s.exec_task_id,
            "title": s.title,
            "position": s.position,
            "kind": s.kind,
        })).collect::<Vec<_>>(),
    })
}

pub(super) async fn registered_root(
    worktree_path: String,
    store: Arc<Store>,
    user_id: String,
) -> Result<PathBuf, ServiceError> {
    tauri::async_runtime::spawn_blocking(move || {
        let roots = store.registered_roots(&user_id).map_err(|_| path_error())?;
        ensure_registered_path(Path::new(&worktree_path), &roots).map_err(|_| path_error())
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// Read the local working draft. Absence is normal for a newly created plan.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_read_plan(
    plan_id: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<WorkingPlanReadResult, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if plan_id.trim().is_empty() {
        return Err(invalid_request());
    }
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let draft = store
            .plan_draft(&user_id, &plan_id)
            .map_err(|_| ServiceError::internal())?;
        Ok(WorkingPlanReadResult {
            body: draft.as_ref().map(|draft| draft.body.clone()),
            digest: draft.map(|draft| draft.digest),
        })
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// Persist one mutable draft with a read digest as its optimistic-concurrency
/// precondition. The draft remains local until Confirm creates a revision.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_write_plan(
    plan_id: String,
    body: String,
    expected_digest: Option<String>,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<WorkingPlanResult, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if plan_id.trim().is_empty() || body.len() > MAX_BODY_BYTES {
        return Err(invalid_request());
    }
    let store = store.inner().clone();
    let digest = digest_hex(body.as_bytes());
    let returned_digest = digest.clone();
    let digest = tauri::async_runtime::spawn_blocking(move || {
        store
            .save_plan_draft(
                &user_id,
                &plan_id,
                &body,
                &digest,
                expected_digest.as_deref(),
            )
            .map_err(|error| {
                if error == "plan draft conflict" {
                    ServiceError::new(
                        "conflict",
                        "This plan changed. Review the latest version before saving.",
                        false,
                    )
                } else {
                    ServiceError::internal()
                }
            })?;
        Ok(returned_digest)
    })
    .await
    .map_err(|_| ServiceError::internal())??;
    Ok(WorkingPlanResult { digest })
}

/// Write the generated `notes.md` beside a plan, or remove it when the plan has
/// no comments. The renderer owns the projection; this command owns the bytes
/// reaching disk, so `plan.md`'s single-writer contract is untouched.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_write_plan_notes(
    slug: String,
    worktree_path: String,
    body: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_slug(&slug) {
        return Err(invalid_request());
    }
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    tauri::async_runtime::spawn_blocking(move || write_plan_notes(&root, &slug, &body))
        .await
        .map_err(|_| ServiceError::internal())?
}

/// Materialize the exact confirmed bytes into a revision-keyed snapshot inside
/// a visible implementation worktree. This is deliberately not the mutable
/// root-level draft that the plan editor autosaves.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_materialize_plan_implementation_snapshot(
    plan_id: String,
    slug: String,
    plan_revision_id: String,
    worktree_path: String,
    body: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_bounded_id(&plan_id) || !valid_slug(&slug) || !valid_bounded_id(&plan_revision_id) {
        return Err(invalid_request());
    }
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let digest = digest_hex(body.as_bytes());
        let document = PreparedDoc {
            logical_path: "plan.md".to_string(),
            kind: "plan".to_string(),
            exec_task_id: None,
            body: body.clone(),
            digest: digest.clone(),
        };
        write_revision(
            &root,
            &slug,
            &plan_id,
            &plan_revision_id,
            &[document],
            &[],
            &digest,
            &digest,
        )
        .map_err(|_| disk_error())?;
        materialize_implementation_snapshot(&root, &slug, &plan_revision_id, &body)
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// Scaffold the root-level Exec contract for an existing registered repository.
/// It is intentionally idempotent and never stages or commits the generated
/// files, leaving Git ownership with the user.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_scaffold_repo(
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<ScaffoldResult, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    let changed = tauri::async_runtime::spawn_blocking(move || scaffold_repository(&root))
        .await
        .map_err(|_| ServiceError::internal())??;
    Ok(ScaffoldResult { changed })
}

/// Record a local plan/worktree relationship after verifying both the path and
/// thread belong to the signed-in user. This local ledger is not cloud data.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_bind_plan_worktree(
    plan_id: String,
    thread_id: String,
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<PlanWorktreeBindingResult, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let valid_id = |value: &str| {
        !value.is_empty()
            && value.len() <= 128
            && value.chars().all(|character| {
                character.is_ascii_alphanumeric() || character == '_' || character == '-'
            })
    };
    if !valid_id(&plan_id) || !valid_id(&thread_id) {
        return Err(invalid_request());
    }
    let root = registered_root(worktree_path, store.inner().clone(), user_id.clone()).await?;
    let canonical_path = root.to_string_lossy().into_owned();
    let store = store.inner().clone();
    let binding = tauri::async_runtime::spawn_blocking(move || {
        store.bind_plan_worktree(&user_id, &plan_id, &thread_id, &canonical_path)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| path_error())?;
    Ok(PlanWorktreeBindingResult {
        plan_id: binding.plan_id,
        slug: None,
        thread_id: binding.thread_id,
        worktree_path: binding.worktree_path,
    })
}

/// Look up the active implementation workspace previously claimed by a plan.
/// This device-local association never changes the plan's editable binding.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_get_plan_implementation_worktree(
    plan_id: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Option<PlanImplementationWorktreeResult>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_bounded_id(&plan_id) {
        return Err(invalid_request());
    }
    let store = store.inner().clone();
    let worktree = tauri::async_runtime::spawn_blocking(move || {
        store.plan_implementation_worktree(&user_id, &plan_id)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| ServiceError::internal())?;
    Ok(worktree.map(|worktree| PlanImplementationWorktreeResult {
        plan_id: worktree.plan_id,
        thread_id: worktree.thread_id,
        worktree_path: worktree.worktree_path,
        confirmed_plan_revision_id: worktree.confirmed_plan_revision_id,
    }))
}

/// Persist the one visible worktree an implementation Run may use before the
/// first plan snapshot or coding session is created. A conflict preserves a
/// still-active workspace, while an unusable archival claim is replaced by the
/// store atomically.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_claim_plan_implementation_worktree(
    plan_id: String,
    thread_id: String,
    confirmed_plan_revision_id: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<PlanImplementationWorktreeResult, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_bounded_id(&plan_id)
        || !valid_bounded_id(&thread_id)
        || !valid_bounded_id(&confirmed_plan_revision_id)
    {
        return Err(invalid_request());
    }
    let store = store.inner().clone();
    let worktree = tauri::async_runtime::spawn_blocking(move || {
        store.claim_plan_implementation_worktree(
            &user_id,
            &plan_id,
            &thread_id,
            &confirmed_plan_revision_id,
        )
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|error| match error {
        PlanImplementationWorktreeClaimError::Conflict => ServiceError::new(
            "conflict",
            "This plan already has an active implementation workspace. Reopen it and try again.",
            false,
        ),
        PlanImplementationWorktreeClaimError::ThreadUnavailable => ServiceError::new(
            "not_found",
            "The implementation workspace is no longer available. Try again.",
            false,
        ),
        PlanImplementationWorktreeClaimError::Internal => ServiceError::internal(),
    })?;
    Ok(PlanImplementationWorktreeResult {
        plan_id: worktree.plan_id,
        thread_id: worktree.thread_id,
        worktree_path: worktree.worktree_path,
        confirmed_plan_revision_id: worktree.confirmed_plan_revision_id,
    })
}

/// Release a claim only when its workspace is no longer active.
///
/// This is a recovery path for a durable row left behind by an interrupted
/// archive. It cannot detach a live implementation workspace.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_release_unusable_plan_implementation_worktree(
    plan_id: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<bool, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_bounded_id(&plan_id) {
        return Err(invalid_request());
    }
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.release_unusable_plan_implementation_worktree(&user_id, &plan_id)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| ServiceError::internal())
}

/// Hydrate the in-memory UI map from the durable device-local binding ledger.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_list_plan_worktree_bindings(
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Vec<PlanWorktreeBindingResult>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bindings = store
            .list_plan_worktree_bindings(&user_id)
            .map_err(|_| ServiceError::internal())?;
        Ok::<_, ServiceError>(
            bindings
                .into_iter()
                .map(|binding| {
                    // The slug is resolved here rather than returned as `None`.
                    // The renderer needs it to read the plan's files, and a
                    // binding that arrives without one leaves the Plan panel
                    // pointing at nothing.
                    let slug =
                        resolve_plan_slug(Path::new(&binding.worktree_path), &binding.plan_id);
                    PlanWorktreeBindingResult {
                        plan_id: binding.plan_id,
                        slug,
                        thread_id: binding.thread_id,
                        worktree_path: binding.worktree_path,
                    }
                })
                .collect(),
        )
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// Every plan checked out in an active repository worktree.
///
/// Bindings alone cannot answer "does this workspace have a plan". A binding is
/// recorded when this device starts the work, and `unambiguous_bindings`
/// deliberately drops a plan that appears in more than one worktree, so a plan
/// the person is plainly working in can have no row at all. The checkout itself
/// is the honest answer, and it survives a new device, a fresh database, and a
/// plan opened in two worktrees at once.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_scan_worktree_plans(
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Vec<WorktreePlanResult>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let workspace = store
            .load_workspace(&user_id)
            .map_err(|_| ServiceError::internal())?;
        let mut found = Vec::new();
        for thread in &workspace.threads {
            let root = Path::new(&thread.worktree_path);
            let Ok(entries) = fs::read_dir(root.join(".exec").join("plans")) else {
                continue;
            };
            for entry in entries.flatten().take(MAX_DOCUMENTS) {
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                if !file_type.is_dir() || file_type.is_symlink() {
                    continue;
                }
                let Some(slug) = entry.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                if !valid_slug(&slug) {
                    continue;
                }
                // A manifest is a bonus, not a requirement. A confirmed plan is
                // `plan.md` plus `reviews/` and carries no manifest at all.
                let plan_id = read_current(root, &slug).ok().and_then(|(manifest, _)| {
                    (manifest.slug == slug
                        && !manifest.plan_id.is_empty()
                        && manifest.plan_id.len() <= 128)
                        .then_some(manifest.plan_id)
                });
                found.push(WorktreePlanResult {
                    thread_id: thread.id.clone(),
                    worktree_path: thread.worktree_path.clone(),
                    slug,
                    plan_id,
                });
            }
        }
        Ok::<_, ServiceError>(found)
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// Recover a missing local binding by inspecting immutable manifests in active
/// worktrees. A plan found in more than one worktree is deliberately skipped:
/// choosing one by scan order would be nondeterministic and could target the
/// wrong local checkout.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_recover_plan_worktree_bindings(
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Vec<PlanWorktreeBindingResult>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let store = store.inner().clone();
    let recovered = tauri::async_runtime::spawn_blocking(move || {
        let workspace = store
            .load_workspace(&user_id)
            .map_err(|_| ServiceError::internal())?;
        // `load_workspace` already excludes deleted and non-active threads, so a
        // stale row pointing at a thread the user removed can never come back.
        let threads: HashMap<&str, &Thread> = workspace
            .threads
            .iter()
            .map(|thread| (thread.id.as_str(), thread))
            .collect();

        let mut recovered = Vec::new();
        let mut bound_plans = HashSet::new();

        // The stored table is the authoritative record and is read first.
        //
        // Recovery used to rebuild bindings purely by scanning worktrees for a
        // revision manifest, which meant a binding committed to SQLite was
        // invisible to the interface whenever the scan could not independently
        // rediscover it - a confirmed plan directory holds `plan.md` and
        // `reviews/`, and has no `current.json` for the scan to read. The
        // durable fact must not depend on a heuristic being able to re-derive it.
        for binding in store
            .list_plan_worktree_bindings(&user_id)
            .map_err(|_| ServiceError::internal())?
        {
            let Some(thread) = threads.get(binding.thread_id.as_str()) else {
                continue;
            };
            let Some(slug) = resolve_plan_slug(Path::new(&thread.worktree_path), &binding.plan_id)
            else {
                continue;
            };
            bound_plans.insert(binding.plan_id.clone());
            recovered.push(PlanWorktreeBindingResult {
                plan_id: binding.plan_id,
                slug: Some(slug),
                thread_id: thread.id.clone(),
                worktree_path: thread.worktree_path.clone(),
            });
        }

        // Then discovery, for a plan checked out in a worktree that has no row
        // yet. This is what adopts work done by a previous application version.
        for candidate in unambiguous_bindings(scan_active_worktrees(&workspace.threads)) {
            if !bound_plans.insert(candidate.plan_id.clone()) {
                continue;
            }
            let binding = store
                .bind_plan_worktree(
                    &user_id,
                    &candidate.plan_id,
                    &candidate.thread_id,
                    &candidate.worktree_path,
                )
                .map_err(|_| ServiceError::internal())?;
            recovered.push(PlanWorktreeBindingResult {
                plan_id: binding.plan_id,
                slug: Some(candidate.slug),
                thread_id: binding.thread_id,
                worktree_path: binding.worktree_path,
            });
        }
        Ok::<_, ServiceError>(recovered)
    })
    .await
    .map_err(|_| ServiceError::internal())??;
    Ok(recovered)
}

/// Compare only the mutable working draft with the immutable confirmed plan.
/// Git propagation is intentionally not inferred here: a dirty worktree says
/// nothing about whether the confirmed bytes are committed or shared.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_plan_content_drift(
    slug: String,
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<PlanContentDriftResult, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_slug(&slug) {
        return Err(invalid_request());
    }
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(working) = read_working_plan_bytes(&root, &slug)? else {
            return Ok(PlanContentDriftResult {
                confirmed: false,
                content_drift: false,
            });
        };
        let (manifest, bodies) = match read_current(&root, &slug) {
            Ok(value) => value,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(PlanContentDriftResult {
                    confirmed: false,
                    content_drift: false,
                });
            }
            Err(_) => return Err(disk_error()),
        };
        let confirmed = manifest
            .members
            .iter()
            .zip(bodies)
            .find(|(member, _)| member.kind == "plan" && member.logical_path == "plan.md")
            .map(|(_, body)| body.into_bytes())
            .ok_or_else(disk_error)?;
        Ok(PlanContentDriftResult {
            confirmed: true,
            content_drift: digest_hex(&working) != digest_hex(&confirmed),
        })
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// Observe Git propagation for the exact bytes in the active immutable plan
/// revision. The repository's persisted default branch owns remote comparison;
/// renderer input cannot select an arbitrary ref.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_plan_git_propagation(
    slug: String,
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<PlanGitPropagationObservation, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_slug(&slug) {
        return Err(invalid_request());
    }
    let root = registered_root(
        worktree_path.clone(),
        store.inner().clone(),
        user_id.clone(),
    )
    .await?;
    let store = store.inner().clone();
    let default_branch = tauri::async_runtime::spawn_blocking(move || {
        store.repository_base_branch_for_worktree(&user_id, &worktree_path)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| ServiceError::internal())?
    .filter(|branch| !branch.is_empty())
    .ok_or_else(|| {
        ServiceError::new(
            "repository_unavailable",
            "Exec couldn't determine this repository's default branch.",
            true,
        )
    })?;
    let root_for_read = root.clone();
    let slug_for_read = slug.clone();
    let confirmed_plan = tauri::async_runtime::spawn_blocking(move || {
        confirmed_plan_path(&root_for_read, &slug_for_read).map_err(|_| disk_error())
    })
    .await
    .map_err(|_| ServiceError::internal())??;
    let relative = PathBuf::from(".exec")
        .join("plans")
        .join(slug)
        .join("plan.md");
    observe_plan_git_propagation(&root, &confirmed_plan, &relative, &default_branch).await
}

// --- commands ----------------------------------------------------------------

/// Publish a plan snapshot to disk (authoritative), then index it. Returns the
/// disk facts and whether the index accepted them.
#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_publish(
    app: AppHandle,
    organization_id: String,
    plan_id: String,
    repository_id: String,
    expected_working_digest: String,
    documents: Vec<PublishDocument>,
    sub_plans: Vec<PublishSubPlan>,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<PublishResult, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if plan_id.trim().is_empty() {
        return Err(invalid_request());
    }

    let (prepared, aggregate_digest) = prepare(documents, &sub_plans)?;
    let plan_document = prepared
        .iter()
        .find(|document| document.kind == "plan" && document.logical_path == "plan.md")
        .ok_or_else(invalid_request)?;
    if prepared
        .iter()
        .filter(|document| document.kind == "plan")
        .count()
        != 1
    {
        return Err(invalid_request());
    }
    let read_store = store.inner().clone();
    let read_user_id = user_id.clone();
    let read_plan_id = plan_id.clone();
    let draft = tauri::async_runtime::spawn_blocking(move || {
        read_store.plan_draft(&read_user_id, &read_plan_id)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| ServiceError::internal())?
    .ok_or_else(|| {
        ServiceError::new(
            "conflict",
            "The local draft is missing. Save it again before confirming.",
            false,
        )
    })?;
    if draft.digest != expected_working_digest || draft.body != plan_document.body {
        return Err(ServiceError::new(
            "conflict",
            "The plan changed. Review the latest version before confirming.",
            false,
        ));
    }
    // Until git-tree reachability drives drift, the tree hash is the content
    // aggregate: stable, deterministic, and enough to detect index vs disk skew.
    let tree_hash = aggregate_digest.clone();
    let plan_revision_id = format!("rev_{}", Uuid::new_v4());
    let stamp_store = store.inner().clone();
    let stamp_user = user_id.clone();
    let stamp_repository = repository_id;
    let repository = tauri::async_runtime::spawn_blocking(move || {
        stamp_store
            .repository(&stamp_user, &stamp_repository)
            .map_err(|_| ServiceError::internal())?
            .ok_or_else(invalid_request)
    })
    .await
    .map_err(|_| ServiceError::internal())??;
    let base_branch = repository.base_branch;
    let (base_commit, planned_against_commit, working_tree_dirty) =
        crate::git::planning_base_stamp(Path::new(&repository.path), &base_branch).await?;

    let mut payload = confirm_payload(
        &plan_revision_id,
        &aggregate_digest,
        &tree_hash,
        &prepared,
        &sub_plans,
    );
    if let Some(object) = payload.as_object_mut() {
        object.insert("baseBranch".into(), base_branch.clone().into());
        object.insert("baseCommit".into(), base_commit.clone().into());
        object.insert(
            "plannedAgainstCommit".into(),
            planned_against_commit.clone().into(),
        );
        object.insert("workingTreeDirty".into(), working_tree_dirty.into());
    }
    let revision = LocalPlanRevision {
        revision_id: plan_revision_id.clone(),
        aggregate_digest: aggregate_digest.clone(),
        tree_hash: tree_hash.clone(),
        documents_json: serde_json::to_string(&payload["members"])
            .map_err(|_| ServiceError::internal())?,
        sub_plans_json: serde_json::to_string(&payload["subPlans"])
            .map_err(|_| ServiceError::internal())?,
        base_branch: Some(base_branch.clone()),
        base_commit: Some(base_commit.clone()),
        planned_against_commit: Some(planned_against_commit.clone()),
        working_tree_dirty,
    };
    let revision_store = store.inner().clone();
    let revision_user_id = user_id;
    let revision_plan_id = plan_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        revision_store.save_local_plan_revision(&revision_user_id, &revision_plan_id, &revision)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| ServiceError::internal())?;
    let (indexed, index_error) = match confirm_plan(&app, &organization_id, &plan_id, payload).await
    {
        Ok(_) => (true, None),
        Err(error) => (false, Some(error.code)),
    };

    Ok(PublishResult {
        plan_revision_id,
        aggregate_digest,
        tree_hash,
        indexed,
        index_error,
    })
}

/// Re-index the current local revision without republishing. Idempotent by the
/// revision id, so retrying after a transient index failure never duplicates a
/// revision. Reads the immutable revision the pointer names.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_reindex(
    app: AppHandle,
    organization_id: String,
    plan_id: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<PublishResult, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let revision_store = store.inner().clone();
    let revision_user_id = user_id;
    let revision_plan_id = plan_id.clone();
    let revision = tauri::async_runtime::spawn_blocking(move || {
        revision_store.latest_local_plan_revision(&revision_user_id, &revision_plan_id)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| ServiceError::internal())?
    .ok_or_else(|| {
        ServiceError::new(
            "plan_revision_unavailable",
            "Confirm this plan again.",
            true,
        )
    })?;
    let payload = serde_json::json!({
        "planRevisionId": revision.revision_id,
        "aggregateDigest": revision.aggregate_digest,
        "treeHash": revision.tree_hash,
        "members": serde_json::from_str::<serde_json::Value>(&revision.documents_json)
            .map_err(|_| ServiceError::internal())?,
        "subPlans": serde_json::from_str::<serde_json::Value>(&revision.sub_plans_json)
            .map_err(|_| ServiceError::internal())?,
        "baseBranch": revision.base_branch,
        "baseCommit": revision.base_commit,
        "plannedAgainstCommit": revision.planned_against_commit,
        "workingTreeDirty": revision.working_tree_dirty,
    });
    let (indexed, index_error) = match confirm_plan(&app, &organization_id, &plan_id, payload).await
    {
        Ok(_) => (true, None),
        Err(error) => (false, Some(error.code)),
    };
    Ok(PublishResult {
        plan_revision_id: revision.revision_id,
        aggregate_digest: revision.aggregate_digest,
        tree_hash: revision.tree_hash,
        indexed,
        index_error,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanBaseDrift {
    planned_commit: String,
    current_commit: String,
}

/// Compare the commit recorded at Confirm with the worktree Run actually
/// created. The claimed implementation row supplies the path, so the renderer
/// cannot ask Git to inspect an arbitrary directory.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_plan_base_drift(
    plan_id: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Option<PlanBaseDrift>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let drift_store = store.inner().clone();
    let lookup_user = user_id.clone();
    let lookup_plan = plan_id.clone();
    let (binding, revision) = tauri::async_runtime::spawn_blocking(move || {
        Ok::<_, String>((
            drift_store.plan_implementation_worktree(&lookup_user, &lookup_plan)?,
            drift_store.latest_local_plan_revision(&lookup_user, &lookup_plan)?,
        ))
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| ServiceError::internal())?;
    let (Some(binding), Some(revision)) = (binding, revision) else {
        return Ok(None);
    };
    let Some(planned_commit) = revision.planned_against_commit else {
        return Ok(None);
    };
    let current_commit = crate::git::current_head(Path::new(&binding.worktree_path)).await?;
    if current_commit == planned_commit {
        return Ok(None);
    }
    Ok(Some(PlanBaseDrift {
        planned_commit,
        current_commit,
    }))
}

// --- ingest (T6): pull-based, self-healing task check-off scanning ------------
//
// Instead of a long-lived filesystem-event watcher (with its missed-event,
// debounce, and overflow edge cases), ingest is a full rescan of the mutable
// progress area on demand. React drives it while a cadence worktree is active,
// so every call is inherently a self-heal: it reads the current bytes and lets
// the server settle each id-keyed transition. The server writes and audits only
// on a real state change, so re-sending an unchanged state is a safe no-op.

/// The outcome of one ingest pass.
#[derive(Debug, Clone, Serialize)]
pub struct IngestResult {
    pub scanned: usize,
    pub transitioned: usize,
}

struct ObservedTask {
    exec_task_id: String,
    checked: bool,
    evidence: String,
    digest: String,
}

/// Extract the stable `exec:task=<id>` marker from a line, if present.
pub(super) fn extract_exec_task_id(line: &str) -> Option<String> {
    let start = line.find("exec:task=")? + "exec:task=".len();
    let id: String = line[start..]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '_' || *c == '-')
        .collect();
    (!id.is_empty()).then_some(id)
}

/// Determine a GFM task line's checkbox state. Returns None when the line has no
/// checkbox, so a malformed line is skipped rather than guessed.
fn line_checkbox(line: &str) -> Option<bool> {
    if line.contains("[x]") || line.contains("[X]") {
        Some(true)
    } else if line.contains("[ ]") {
        Some(false)
    } else {
        None
    }
}

/// Parse one progress task file into its id, checkbox, and evidence. Evidence is
/// the trimmed text that follows the task line, capped so a runaway file cannot
/// grow the payload without bound.
fn parse_progress_task(content: &str) -> Option<ObservedTask> {
    let lines: Vec<&str> = content.lines().collect();
    for (index, line) in lines.iter().enumerate() {
        let Some(exec_task_id) = extract_exec_task_id(line) else {
            continue;
        };
        let checked = line_checkbox(line)?;
        let mut evidence = String::new();
        for next in &lines[index + 1..] {
            let trimmed = next.trim();
            if trimmed.is_empty() {
                if !evidence.is_empty() {
                    break;
                }
                continue;
            }
            if !evidence.is_empty() {
                evidence.push(' ');
            }
            evidence.push_str(trimmed);
            if evidence.len() >= 2048 {
                evidence.truncate(2048);
                break;
            }
        }
        return Some(ObservedTask {
            exec_task_id,
            checked,
            evidence,
            digest: digest_hex(content.as_bytes()),
        });
    }
    None
}

/// Read and parse every progress task file for a plan. Unparseable files are
/// skipped, never guessed.
fn read_progress_tasks(root: &Path, slug: &str) -> io::Result<Vec<ObservedTask>> {
    let dir = root
        .join(".exec")
        .join("plans")
        .join(slug)
        .join("progress")
        .join("tasks");
    let mut out = Vec::new();
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(out),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let content = fs::read_to_string(&path)?;
        if let Some(task) = parse_progress_task(&content) {
            out.push(task);
        }
    }
    Ok(out)
}

/// Scan the progress area and settle every id-keyed transition. Owner-only
/// authorization is enforced server-side; this only reports what disk shows.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_ingest(
    app: AppHandle,
    organization_id: String,
    plan_id: String,
    slug: String,
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<IngestResult, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_slug(&slug) {
        return Err(invalid_request());
    }
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;

    let slug_owned = slug.clone();
    let tasks =
        tauri::async_runtime::spawn_blocking(move || read_progress_tasks(&root, &slug_owned))
            .await
            .map_err(|_| ServiceError::internal())?
            .map_err(|_| disk_error())?;

    let scanned = tasks.len();
    let mut transitioned = 0;
    for task in tasks {
        let payload = serde_json::json!({
            "execTaskId": task.exec_task_id,
            "checked": task.checked,
            "evidence": task.evidence,
            "digest": task.digest,
            "source": "harness",
        });
        // One task's ingest failure must not abort the pass; the next rescan will
        // retry it. A failed observe is never treated as a transition.
        if let Ok(value) = observe_task(&app, &organization_id, &plan_id, payload).await {
            if value
                .get("transitioned")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                transitioned += 1;
            }
        }
    }
    Ok(IngestResult {
        scanned,
        transitioned,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawAIReview {
    schema_version: u8,
    plan_revision_id: String,
    plan_digest: String,
    harness_id: String,
    model_id: String,
    verdict: String,
    comments: Vec<RawAIReviewComment>,
    #[serde(default)]
    suggested_fixes: Vec<RawSuggestedFix>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawAIReviewComment {
    id: Option<String>,
    section: String,
    selection: String,
    severity: String,
    body: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawSuggestedFix {
    comment_id: String,
    note: String,
}

fn valid_bounded_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '_' || character == '-'
        })
}

fn reviews_dir(root: &Path, slug: &str, create: bool) -> io::Result<PathBuf> {
    let directory = root.join(".exec").join("plans").join(slug).join("reviews");
    if create {
        fs::create_dir_all(&directory)?;
    }
    let metadata = fs::symlink_metadata(&directory)?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "review location is not a directory",
        ));
    }
    if fs::canonicalize(&directory)? != directory {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "review location contains a symbolic link",
        ));
    }
    Ok(directory)
}

pub(super) fn read_bounded(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() || metadata.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file is not a bounded regular file",
        ));
    }
    let file = File::open(path)?;
    // The stat above described a path, not this handle. Between the two calls the
    // name could have been replaced with a symlink or a device, so re-check the
    // open handle itself and confirm it is the same object we approved.
    let opened = file.metadata()?;
    if !opened.is_file() || opened.len() > limit || !same_object(&metadata, &opened) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file changed identity while it was being opened",
        ));
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file exceeds limit",
        ));
    }
    Ok(bytes)
}

/// Whether two stat results describe the same filesystem object.
#[cfg(unix)]
fn same_object(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

/// Without inode identity the size and file-type checks above are all we have.
#[cfg(not(unix))]
fn same_object(_a: &fs::Metadata, _b: &fs::Metadata) -> bool {
    true
}

fn validate_ai_review(
    bytes: &[u8],
    expected_revision: &str,
    expected_digest: &str,
    expected_harness: &str,
    expected_model: &str,
) -> Result<(String, Vec<AIReviewCommentPayload>), &'static str> {
    validate_ai_review_within(
        bytes,
        expected_revision,
        expected_digest,
        expected_harness,
        expected_model,
        MAX_AI_REVIEW_COMMENTS,
    )
}

/// Validate one reviewer's output against the exact input it was given.
///
/// `comment_limit` is the run's own allotment, not the batch ceiling. A batch of
/// three reviewers divides 200 comments between them before any of them starts,
/// so a reviewer that returns more than its share is refused here rather than
/// being allowed to consume the budget its peers were promised. A single-run
/// batch is simply the case where the allotment equals the ceiling.
pub(crate) fn validate_ai_review_within(
    bytes: &[u8],
    expected_revision: &str,
    expected_digest: &str,
    expected_harness: &str,
    expected_model: &str,
    comment_limit: usize,
) -> Result<(String, Vec<AIReviewCommentPayload>), &'static str> {
    let review: RawAIReview = serde_json::from_slice(bytes).map_err(|_| "parse_error")?;
    if review.schema_version != 1 {
        return Err("unsupported_schema");
    }
    if review.plan_revision_id != expected_revision || review.plan_digest != expected_digest {
        return Err("stale_revision");
    }
    if review.harness_id != expected_harness || review.model_id != expected_model {
        return Err("identity_mismatch");
    }
    if !matches!(review.verdict.as_str(), "approved" | "changes_requested")
        || review.comments.len() > comment_limit.min(MAX_AI_REVIEW_COMMENTS)
    {
        return Err("invalid_output");
    }
    let fixes: HashMap<&str, &str> = review
        .suggested_fixes
        .iter()
        .map(|fix| (fix.comment_id.as_str(), fix.note.as_str()))
        .collect();
    let mut seen = std::collections::HashSet::new();
    let mut comments = Vec::with_capacity(review.comments.len());
    for comment in review.comments {
        if comment.section.len() > 512
            || comment.selection.len() > 2048
            || comment.body.trim().is_empty()
            || comment.body.len() > 4096
            || !matches!(comment.severity.as_str(), "low" | "med" | "high")
        {
            return Err("invalid_output");
        }
        let id = match comment.id {
            Some(id) if valid_bounded_id(&id) => id,
            Some(_) => return Err("invalid_output"),
            None => format!(
                "comment_{}",
                &digest_hex(
                    format!(
                        "{}\0{}\0{}",
                        comment.section, comment.selection, comment.body
                    )
                    .as_bytes()
                )[..32]
            ),
        };
        if !seen.insert(id.clone()) {
            return Err("duplicate_comment");
        }
        let suggested_fix = fixes.get(id.as_str()).copied().unwrap_or_default();
        if suggested_fix.len() > 4096 {
            return Err("invalid_output");
        }
        comments.push(AIReviewCommentPayload {
            id,
            section: comment.section,
            selection: comment.selection,
            severity: comment.severity,
            body: comment.body,
            suggested_fix: suggested_fix.to_string(),
        });
    }
    if review
        .suggested_fixes
        .iter()
        .any(|fix| !seen.contains(&fix.comment_id))
    {
        return Err("orphaned_fix");
    }
    Ok((review.verdict, comments))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn exec_prepare_ai_review(
    slug: String,
    run_id: String,
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<AIReviewPreparation, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let root = registered_plan_root(
        &slug,
        &run_id,
        worktree_path,
        store.inner().clone(),
        user_id,
    )
    .await?;
    prepare_plan_review_output(root, slug, run_id).await
}

/// Resolve and authorize the worktree a plan review will read and write inside.
///
/// Separate from the command above because the native coordinator needs the
/// same authorization without an IPC frame around it. Keeping one function
/// means a coordinator-started review can never reach a directory the renderer
/// would have been refused.
pub(crate) async fn registered_plan_root(
    slug: &str,
    run_id: &str,
    worktree_path: String,
    store: Arc<Store>,
    user_id: String,
) -> Result<PathBuf, ServiceError> {
    if !valid_slug(slug) || !valid_bounded_id(run_id) {
        return Err(invalid_request());
    }
    registered_root(worktree_path, store, user_id).await
}

/// Create the review output location and report the exact input identity.
///
/// The returned revision and digest are read from disk, never from the caller,
/// so a review can only ever be attributed to content this machine actually
/// confirmed.
pub(crate) async fn prepare_plan_review_output(
    root: PathBuf,
    slug: String,
    run_id: String,
) -> Result<AIReviewPreparation, ServiceError> {
    tauri::async_runtime::spawn_blocking(move || {
        let (manifest, _) = read_current(&root, &slug).map_err(|_| disk_error())?;
        let directory = reviews_dir(&root, &slug, true).map_err(|_| disk_error())?;
        fsync_dir(&directory).map_err(|_| disk_error())?;
        Ok(AIReviewPreparation {
            relative_path: format!(".exec/plans/{slug}/reviews/{run_id}.json"),
            plan_revision_id: manifest.plan_revision_id,
            plan_digest: manifest.aggregate_digest,
        })
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// Exactly what one reviewer's output must claim to be accepted.
///
/// Grouped rather than passed loose because these five values are one fact -
/// the input this run was given - and separating them is how a caller ends up
/// validating a reviewer's output against another reviewer's identity.
#[derive(Debug, Clone)]
pub(crate) struct PlanReviewExpectation {
    pub plan_revision_id: String,
    pub plan_digest: String,
    pub harness_id: String,
    pub model_id: String,
    /// This run's own allotment, never the batch ceiling.
    pub comment_limit: usize,
}

/// One reviewer's validated output, read from disk.
///
/// Returns the reason code on every failure path so the coordinator can settle
/// the run with a stable, non-sensitive code instead of turning arbitrary
/// harness output into user-facing text.
pub(crate) async fn read_plan_review_output(
    root: PathBuf,
    slug: String,
    run_id: String,
    expected: PlanReviewExpectation,
) -> Result<(String, Vec<AIReviewCommentPayload>), &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = reviews_dir(&root, &slug, false)
            .map_err(|_| "output_unreadable")?
            .join(format!("{run_id}.json"));
        let bytes = read_bounded(&path, MAX_AI_REVIEW_BYTES).map_err(|error| {
            if error.kind() == io::ErrorKind::InvalidData {
                "output_too_large"
            } else {
                "output_unreadable"
            }
        })?;
        validate_ai_review_within(
            &bytes,
            &expected.plan_revision_id,
            &expected.plan_digest,
            &expected.harness_id,
            &expected.model_id,
            expected.comment_limit,
        )
    })
    .await
    .unwrap_or(Err("output_unreadable"))
}

/// Erase one reviewer's raw output, reporting whether it is actually gone.
///
/// Raw harness output is never retained past ingestion: it is untrusted, it is
/// unbounded in content, and everything worth keeping has already been
/// validated into bounded comments. A missing file is success, because the goal
/// is absence rather than deletion - but a file that could not be removed is a
/// failure the caller must not paper over by retiring its recovery journal.
pub(crate) async fn discard_plan_review_output(
    root: PathBuf,
    slug: String,
    run_id: String,
) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(directory) = reviews_dir(&root, &slug, false) else {
            // No reviews directory means no raw output to erase.
            return true;
        };
        match fs::remove_file(directory.join(format!("{run_id}.json"))) {
            Ok(()) => true,
            Err(error) => error.kind() == io::ErrorKind::NotFound,
        }
    })
    .await
    .unwrap_or(false)
}

/// Erase raw review output that no run in this batch owns.
///
/// A run settled from outside its own task - Stop on a queued reviewer, or
/// recovery after a restart - cannot locate its raw output, because the journal
/// deliberately holds no source path. This is where that is put right: the next
/// review of the same plan knows the directory, so it removes every result file
/// that does not belong to the batch about to start and reports which runs
/// those were, so their journal rows can finally be retired.
pub(crate) async fn discard_foreign_plan_review_outputs(
    root: PathBuf,
    slug: String,
    keep: Vec<String>,
) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(directory) = reviews_dir(&root, &slug, false) else {
            return Vec::new();
        };
        let Ok(entries) = fs::read_dir(&directory) else {
            return Vec::new();
        };
        let mut removed = Vec::new();
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            // Only this batch's own result documents. A mediated proposal lives
            // in the same directory under a different suffix and is a person's
            // pending work, not an abandoned artifact.
            let Some(run_id) = name.strip_suffix(".json") else {
                continue;
            };
            if run_id.ends_with(".proposed") || keep.iter().any(|kept| kept == run_id) {
                continue;
            }
            if fs::remove_file(entry.path()).is_ok() {
                removed.push(run_id.to_string());
            }
        }
        removed
    })
    .await
    .unwrap_or_default()
}

#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
pub async fn exec_ingest_ai_review(
    app: AppHandle,
    organization_id: String,
    plan_id: String,
    slug: String,
    run_id: String,
    worktree_path: String,
    harness_id: String,
    model_id: String,
    plan_revision_id: String,
    plan_digest: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<serde_json::Value, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_slug(&slug)
        || !valid_bounded_id(&run_id)
        || !valid_bounded_id(&plan_revision_id)
        || plan_digest.len() != 64
        || !plan_digest
            .chars()
            .all(|character| character.is_ascii_hexdigit())
        || harness_id.len() > 128
        || model_id.len() > 256
    {
        return Err(invalid_request());
    }
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    let slug_for_read = slug.clone();
    let run_for_read = run_id.clone();
    let harness_for_read = harness_id.clone();
    let model_for_read = model_id.clone();
    let revision_for_read = plan_revision_id.clone();
    let digest_for_read = plan_digest.clone();
    let parsed = tauri::async_runtime::spawn_blocking(move || {
        let path = reviews_dir(&root, &slug_for_read, false)
            .map_err(|_| "output_unreadable")?
            .join(format!("{run_for_read}.json"));
        let bytes = read_bounded(&path, MAX_AI_REVIEW_BYTES).map_err(|error| {
            if error.kind() == io::ErrorKind::InvalidData {
                "output_too_large"
            } else {
                "output_unreadable"
            }
        })?;
        let (verdict, comments) = validate_ai_review(
            &bytes,
            &revision_for_read,
            &digest_for_read,
            &harness_for_read,
            &model_for_read,
        )?;
        Ok::<_, &'static str>((verdict, comments))
    })
    .await
    .map_err(|_| ServiceError::internal())?;

    match parsed {
        Ok((verdict, comments)) => {
            ingest_ai_review(
                &app,
                &organization_id,
                &plan_id,
                &run_id,
                &plan_revision_id,
                &harness_id,
                &model_id,
                "succeeded",
                "",
                &verdict,
                &comments,
                &format!("{run_id}-succeeded"),
            )
            .await
        }
        Err(reason) => {
            let _ = ingest_ai_review(
                &app,
                &organization_id,
                &plan_id,
                &run_id,
                &plan_revision_id,
                &harness_id,
                &model_id,
                "failed",
                reason,
                "",
                &[],
                &format!("{run_id}-failed"),
            )
            .await;
            Err(ServiceError::new(
                "ai_review_invalid",
                "The AI review could not be verified. Run it again.",
                true,
            ))
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn exec_read_ai_proposal(
    slug: String,
    proposal_id: String,
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<AIProposalResult, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    if !valid_slug(&slug) || !valid_bounded_id(&proposal_id) {
        return Err(invalid_request());
    }
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = reviews_dir(&root, &slug, false)
            .map_err(|_| disk_error())?
            .join(format!("{proposal_id}.proposed.md"));
        let bytes = read_bounded(&path, MAX_BODY_BYTES as u64).map_err(|_| disk_error())?;
        let body = String::from_utf8(bytes).map_err(|_| invalid_request())?;
        if body.trim().is_empty() {
            return Err(invalid_request());
        }
        Ok(AIProposalResult { body })
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

fn current_revision_dir(root: &Path, slug: &str) -> io::Result<PathBuf> {
    let base = root.join(".exec").join("plans").join(slug);
    let pointer = fs::read_to_string(base.join("current.json"))?;
    #[derive(Deserialize)]
    struct Pointer {
        #[serde(rename = "planRevisionId")]
        plan_revision_id: String,
    }
    let pointer: Pointer = serde_json::from_str(&pointer)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    if pointer.plan_revision_id.is_empty()
        || pointer.plan_revision_id.len() > 128
        || !pointer
            .plan_revision_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unsafe plan revision id",
        ));
    }
    Ok(base.join("revisions").join(pointer.plan_revision_id))
}

fn confirmed_plan_path(root: &Path, slug: &str) -> io::Result<PathBuf> {
    let revision_dir = current_revision_dir(root, slug)?;
    let manifest_raw = fs::read(revision_dir.join("manifest.json"))?;
    let manifest: Manifest = serde_json::from_slice(&manifest_raw)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    let member = manifest
        .members
        .iter()
        .find(|member| member.kind == "plan" && member.logical_path == "plan.md")
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "missing plan document"))?;
    if !valid_logical_path(&member.logical_path) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unsafe logical path",
        ));
    }
    Ok(revision_dir.join(&member.logical_path))
}

/// Read the active revision named by `current.json` and its document bodies.
fn read_current(root: &Path, slug: &str) -> io::Result<(Manifest, Vec<String>)> {
    let revision_dir = current_revision_dir(root, slug)?;
    let manifest_raw = fs::read(revision_dir.join("manifest.json"))?;
    let manifest: Manifest = serde_json::from_slice(&manifest_raw)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    let mut bodies = Vec::with_capacity(manifest.members.len());
    for member in &manifest.members {
        if !valid_logical_path(&member.logical_path) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unsafe logical path",
            ));
        }
        bodies.push(fs::read_to_string(revision_dir.join(&member.logical_path))?);
    }
    Ok((manifest, bodies))
}

/// The plan directory in `root` that belongs to `plan_id`, when that can be
/// established without guessing.
///
/// The bindings table stores no slug, and the renderer needs one to read the
/// plan's files. An exact manifest match is preferred. Failing that, a worktree
/// holding exactly one plan directory is unambiguous by construction - which is
/// the ordinary case, because a plan worktree is created for one plan.
///
/// Returns `None` rather than guessing when several plans share a worktree and
/// none identifies itself, because a wrong slug would read another plan's files.
fn resolve_plan_slug(root: &Path, plan_id: &str) -> Option<String> {
    let entries = fs::read_dir(root.join(".exec").join("plans")).ok()?;
    let mut candidates = Vec::new();
    for entry in entries.flatten().take(MAX_DOCUMENTS) {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() || file_type.is_symlink() {
            continue;
        }
        let Some(slug) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if !valid_slug(&slug) {
            continue;
        }
        if let Ok((manifest, _)) = read_current(root, &slug) {
            if manifest.slug == slug && manifest.plan_id == plan_id {
                return Some(slug);
            }
        }
        candidates.push(slug);
    }
    match candidates.len() {
        1 => candidates.pop(),
        _ => None,
    }
}

/// Best-effort scan of a bounded, trusted local worktree set. Malformed,
/// incomplete, or inaccessible plans are ignored so a single stale checkout
/// cannot prevent recovery for every other active thread.
fn scan_active_worktrees(threads: &[Thread]) -> Vec<RecoveredBinding> {
    let mut discovered = Vec::new();
    for thread in threads {
        let root = Path::new(&thread.worktree_path);
        let plans_dir = root.join(".exec").join("plans");
        let Ok(entries) = fs::read_dir(plans_dir) else {
            continue;
        };
        for entry in entries.flatten().take(MAX_DOCUMENTS) {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if !file_type.is_dir() || file_type.is_symlink() {
                continue;
            }
            let Some(slug) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            if !valid_slug(&slug) {
                continue;
            }
            let Ok((manifest, _)) = read_current(root, &slug) else {
                continue;
            };
            if manifest.slug != slug || manifest.plan_id.is_empty() || manifest.plan_id.len() > 128
            {
                continue;
            }
            discovered.push(RecoveredBinding {
                plan_id: manifest.plan_id,
                slug,
                thread_id: thread.id.clone(),
                worktree_path: thread.worktree_path.clone(),
            });
        }
    }
    discovered
}

fn unambiguous_bindings(candidates: Vec<RecoveredBinding>) -> Vec<RecoveredBinding> {
    let mut occurrences = HashMap::<String, usize>::new();
    for candidate in &candidates {
        *occurrences.entry(candidate.plan_id.clone()).or_default() += 1;
    }
    candidates
        .into_iter()
        .filter(|candidate| occurrences.get(&candidate.plan_id) == Some(&1))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temporary_root() -> PathBuf {
        std::env::temp_dir().join(format!("exec-working-plan-test-{}", Uuid::new_v4()))
    }

    #[test]
    fn ai_review_validation_binds_revision_identity_and_derives_stable_ids() {
        let raw = serde_json::json!({
            "schemaVersion": 1,
            "planRevisionId": "rev_1",
            "planDigest": "digest",
            "harnessId": "codex",
            "modelId": "gpt-5",
            "verdict": "changes_requested",
            "comments": [{
                "section": "Reliability",
                "selection": "retry forever",
                "severity": "high",
                "body": "Bound the retry budget."
            }]
        });
        let (verdict, comments) = validate_ai_review(
            serde_json::to_string(&raw).unwrap().as_bytes(),
            "rev_1",
            "digest",
            "codex",
            "gpt-5",
        )
        .unwrap();
        assert_eq!(verdict, "changes_requested");
        assert_eq!(comments.len(), 1);
        assert!(comments[0].id.starts_with("comment_"));

        assert_eq!(
            validate_ai_review(
                serde_json::to_string(&raw).unwrap().as_bytes(),
                "rev_2",
                "digest",
                "codex",
                "gpt-5",
            )
            .unwrap_err(),
            "stale_revision"
        );
    }

    #[test]
    fn ai_review_validation_rejects_unknown_fields_and_duplicate_comments() {
        let unknown = br#"{"schemaVersion":1,"planRevisionId":"rev_1","planDigest":"digest","harnessId":"codex","modelId":"gpt-5","verdict":"approved","comments":[],"extra":true}"#;
        assert_eq!(
            validate_ai_review(unknown, "rev_1", "digest", "codex", "gpt-5").unwrap_err(),
            "parse_error"
        );
        let duplicate = serde_json::json!({
            "schemaVersion": 1,
            "planRevisionId": "rev_1",
            "planDigest": "digest",
            "harnessId": "codex",
            "modelId": "gpt-5",
            "verdict": "approved",
            "comments": [
                {"id":"same","section":"A","selection":"x","severity":"low","body":"one"},
                {"id":"same","section":"B","selection":"y","severity":"med","body":"two"}
            ]
        });
        assert_eq!(
            validate_ai_review(
                serde_json::to_string(&duplicate).unwrap().as_bytes(),
                "rev_1",
                "digest",
                "codex",
                "gpt-5",
            )
            .unwrap_err(),
            "duplicate_comment"
        );
    }

    #[cfg(unix)]
    #[test]
    fn ai_review_directory_rejects_symbolic_link_redirection() {
        use std::os::unix::fs::symlink;

        let root = temporary_root();
        let plan = root.join(".exec/plans/release-plan");
        let outside = temporary_root();
        fs::create_dir_all(&plan).unwrap();
        fs::create_dir_all(&outside).unwrap();
        symlink(&outside, plan.join("reviews")).unwrap();

        assert!(reviews_dir(&root, "release-plan", false).is_err());

        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }

    #[test]
    fn prepare_rejects_duplicate_sub_plan_positions_and_ids() {
        let plan_doc = || PublishDocument {
            logical_path: "plan.md".to_string(),
            kind: "plan".to_string(),
            exec_task_id: None,
            body: "# Plan\n".to_string(),
        };
        let sub = |id: &str, position: i32| PublishSubPlan {
            exec_task_id: id.to_string(),
            title: "Task".to_string(),
            position,
            kind: "implementation".to_string(),
        };

        // Distinct ids that collide on position would overwrite one progress file.
        assert!(prepare(vec![plan_doc()], &[sub("t1", 0), sub("t2", 0)]).is_err());
        // A duplicate id is rejected regardless of position.
        assert!(prepare(vec![plan_doc()], &[sub("t1", 0), sub("t1", 1)]).is_err());
        // Unique ids and positions are accepted.
        assert!(prepare(vec![plan_doc()], &[sub("t1", 0), sub("t2", 1)]).is_ok());
    }

    #[test]
    fn materialized_plan_read_refuses_a_file_larger_than_a_plan_may_be() {
        let root = temporary_root();
        let path = materialized_plan_path(&root, "ledger");
        fs::create_dir_all(path.parent().expect("plan directory")).expect("create");

        // An agent writes this file directly, so it can exceed what the writer
        // would ever accept. Handing that back would leave the editor holding a
        // document it is unable to save.
        fs::write(&path, "x".repeat(MAX_BODY_BYTES + 1)).expect("write oversized");
        assert!(
            read_working_plan_bytes(&root, "ledger").is_err(),
            "an oversized plan must be refused at the read boundary"
        );

        // The boundary itself still reads, so the limit is inclusive.
        fs::write(&path, "x".repeat(MAX_BODY_BYTES)).expect("write at limit");
        let result = read_working_plan_bytes(&root, "ledger").expect("a plan at the limit reads");
        assert_eq!(result.expect("body").len(), MAX_BODY_BYTES);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn implementation_snapshot_is_revision_keyed_and_create_only() {
        let root = temporary_root();
        fs::create_dir_all(&root).unwrap();
        materialize_implementation_snapshot(&root, "release-plan", "rev_1", "# Plan\n").unwrap();
        // Retrying the same Run is a no-op when the durable bytes are exactly
        // the same, even when this worktree was checked out from a branch that
        // already contains the snapshot.
        materialize_implementation_snapshot(&root, "release-plan", "rev_1", "# Plan\n").unwrap();
        let path = root.join(".exec/plans/release-plan/implementation-snapshots/rev_1/plan.md");
        assert_eq!(fs::read_to_string(&path).unwrap(), "# Plan\n");
        let error =
            materialize_implementation_snapshot(&root, "release-plan", "rev_1", "# Different\n")
                .expect_err("a snapshot must never be silently overwritten");
        assert_eq!(error.code, "conflict");
        assert_eq!(fs::read_to_string(&path).unwrap(), "# Plan\n");
        assert_eq!(
            fs::read_to_string(root.join(".exec/.gitignore")).unwrap(),
            "plans/*/implementation-snapshots/\n"
        );
        assert!(!materialized_plan_path(&root, "release-plan").exists());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn implementation_snapshot_ignore_preserves_existing_exec_rules() {
        let root = temporary_root();
        let exec_root = root.join(".exec");
        fs::create_dir_all(&exec_root).unwrap();
        fs::write(exec_root.join(".gitignore"), "reviews/\n").unwrap();

        materialize_implementation_snapshot(&root, "release-plan", "rev_1", "# Plan\n").unwrap();
        materialize_implementation_snapshot(&root, "release-plan", "rev_1", "# Plan\n").unwrap();

        assert_eq!(
            fs::read_to_string(exec_root.join(".gitignore")).unwrap(),
            "reviews/\nplans/*/implementation-snapshots/\n"
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn plan_notes_are_replaced_whole_and_removed_when_the_plan_has_none() {
        let root = temporary_root();
        let path = plan_notes_path(&root, "release-plan");

        // A projection is never merged: the second write must leave the first
        // nowhere on disk, or a resolved thread would linger for a harness.
        write_plan_notes(&root, "release-plan", "# Comments\n\nfirst\n").unwrap();
        write_plan_notes(&root, "release-plan", "# Comments\n\nsecond\n").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "# Comments\n\nsecond\n");

        // No comments means no file at all, so a plan nobody commented on adds
        // nothing to the repository. Removing it twice must stay successful.
        write_plan_notes(&root, "release-plan", "").unwrap();
        assert!(!path.exists());
        write_plan_notes(&root, "release-plan", "").unwrap();

        // The materialized plan is a different file with a different owner:
        // writing notes must never disturb it.
        let plan_path = materialized_plan_path(&root, "release-plan");
        fs::create_dir_all(plan_path.parent().unwrap()).unwrap();
        fs::write(&plan_path, "# Plan\n").unwrap();
        write_plan_notes(&root, "release-plan", "# Comments\n").unwrap();
        assert_eq!(
            fs::read_to_string(materialized_plan_path(&root, "release-plan")).unwrap(),
            "# Plan\n"
        );

        // Nothing is left behind by the atomic staging step.
        let leftovers: Vec<_> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "staging files left behind: {leftovers:?}"
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn plan_notes_have_no_size_limit() {
        let root = temporary_root();
        // A review conversation is as long as the team made it. The plan body
        // limit exists because plan.md is a spec; notes are a record.
        let body = "note\n".repeat(MAX_BODY_BYTES);
        write_plan_notes(&root, "release-plan", &body).unwrap();
        assert_eq!(
            fs::read_to_string(plan_notes_path(&root, "release-plan"))
                .unwrap()
                .len(),
            body.len()
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn materialized_plan_read_reports_absence_rather_than_failing() {
        let root = temporary_root();
        assert!(read_working_plan_bytes(&root, "ledger")
            .expect("absence is normal")
            .is_none());
    }

    #[test]
    fn current_revision_pointer_cannot_escape_the_plan_directory() {
        let root = temporary_root();
        let plan_root = root.join(".exec/plans/release-plan");
        fs::create_dir_all(&plan_root).unwrap();
        fs::write(
            plan_root.join("current.json"),
            r#"{"planRevisionId":"../../outside"}"#,
        )
        .unwrap();

        let error = current_revision_dir(&root, "release-plan")
            .expect_err("a revision pointer must be one safe path segment");
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn repository_scaffolding_is_idempotent_and_preserves_user_instructions() {
        let root = temporary_root();
        fs::create_dir_all(&root).unwrap();
        let agents = root.join("AGENTS.md");
        fs::write(&agents, "# User instructions\n\nKeep this paragraph.\n").unwrap();

        assert!(scaffold_repository(&root).unwrap());
        assert!(!scaffold_repository(&root).unwrap());
        assert!(root.join(".exec/config.json").exists());
        assert!(root.join(".exec/README.md").exists());
        assert!(root.join(".exec/plans").is_dir());
        let instructions = fs::read_to_string(agents).unwrap();
        assert!(instructions.contains("Keep this paragraph."));
        assert_eq!(instructions.matches(MANAGED_BLOCK_START).count(), 1);
        assert_eq!(instructions.matches(MANAGED_BLOCK_END).count(), 1);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn malformed_managed_markers_fail_without_rewriting_user_file() {
        let root = temporary_root();
        fs::create_dir_all(&root).unwrap();
        let agents = root.join("AGENTS.md");
        let original = format!("before\n{MANAGED_BLOCK_START}\nafter\n");
        fs::write(&agents, &original).unwrap();

        let error = scaffold_repository(&root).expect_err("an incomplete marker pair must fail");
        assert_eq!(error.code, "exec_scaffold_conflict");
        assert_eq!(fs::read_to_string(agents).unwrap(), original);
        assert!(!root.join(".exec").exists());

        fs::remove_dir_all(root).unwrap();
    }

    /// A confirmed plan on disk is `plan.md` plus `reviews/`. It has no
    /// `current.json`, so the manifest scan that recovery used to rely on finds
    /// nothing there. The slug must still resolve, or the workspace Plan tab
    /// never appears for the plan the person is actually working on.
    #[test]
    fn a_confirmed_plan_without_a_revision_manifest_still_resolves_its_slug() {
        let root = temporary_root();
        let slug = "change-the-package-name-c5ac71";
        let plan_dir = root.join(".exec").join("plans").join(slug);
        fs::create_dir_all(plan_dir.join("reviews")).unwrap();
        fs::write(plan_dir.join("plan.md"), "# Plan\n").unwrap();

        assert!(
            read_current(&root, slug).is_err(),
            "precondition: the manifest scan cannot read this layout",
        );
        assert_eq!(
            resolve_plan_slug(&root, "plan_eccf5ef8"),
            Some(slug.to_string()),
            "one plan directory in a worktree is unambiguous by construction",
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn slug_resolution_refuses_to_guess_between_two_unidentified_plans() {
        let root = temporary_root();
        for slug in ["first-plan-aaaaaa", "second-plan-bbbbbb"] {
            let dir = root.join(".exec").join("plans").join(slug);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("plan.md"), "# Plan\n").unwrap();
        }

        // A wrong slug would read another plan's declaration and name the wrong
        // task, which is worse than showing nothing.
        assert_eq!(resolve_plan_slug(&root, "plan_eccf5ef8"), None);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn slug_resolution_prefers_an_exact_manifest_match_over_the_only_directory() {
        let root = temporary_root();
        let document = PreparedDoc {
            logical_path: "plan.md".to_string(),
            kind: "plan".to_string(),
            exec_task_id: None,
            body: "# Plan\n".to_string(),
            digest: digest_hex(b"# Plan\n"),
        };
        write_revision(
            &root,
            "identified-plan-aaaaaa",
            "plan_wanted",
            "rev_1",
            std::slice::from_ref(&document),
            &[],
            "aggregate",
            "tree",
        )
        .unwrap();
        let other = root.join(".exec").join("plans").join("bare-plan-bbbbbb");
        fs::create_dir_all(&other).unwrap();
        fs::write(other.join("plan.md"), "# Plan\n").unwrap();

        assert_eq!(
            resolve_plan_slug(&root, "plan_wanted"),
            Some("identified-plan-aaaaaa".to_string()),
        );
        // And it does not fall back to the bare directory for an unrelated plan.
        assert_eq!(resolve_plan_slug(&root, "plan_other"), None);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn binding_recovery_skips_a_plan_found_in_multiple_active_worktrees() {
        let first_root = temporary_root();
        let second_root = temporary_root();
        let document = PreparedDoc {
            logical_path: "plan.md".to_string(),
            kind: "plan".to_string(),
            exec_task_id: None,
            body: "# Plan\n".to_string(),
            digest: digest_hex(b"# Plan\n"),
        };
        for root in [&first_root, &second_root] {
            write_revision(
                root,
                "release-plan",
                "plan_1",
                "rev_1",
                std::slice::from_ref(&document),
                &[],
                "aggregate",
                "tree",
            )
            .unwrap();
        }
        let thread = |id: &str, root: &Path| Thread {
            id: id.to_string(),
            repository_id: Some("repo_1".to_string()),
            kind: crate::store::ThreadKind::Repository,
            title: id.to_string(),
            branch: id.to_string(),
            worktree_path: root.to_string_lossy().into_owned(),
            last_active: 0,
            pinned: false,
            created_at: 0,
            updated_at: 0,
            state: "active".to_string(),
            archive_commit: None,
            archived_at: None,
        };
        assert!(unambiguous_bindings(scan_active_worktrees(&[
            thread("wt-1", &first_root),
            thread("wt-2", &second_root),
        ]))
        .is_empty());

        fs::remove_dir_all(first_root).unwrap();
        fs::remove_dir_all(second_root).unwrap();
    }
}
