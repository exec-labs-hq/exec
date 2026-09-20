//! Worktree-local .exec paths, snapshots, and generated notes.

use super::*;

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
pub fn ensure_ignore_rule(root: &Path, rule: &str) -> io::Result<bool> {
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
pub fn resolve_exec_directory(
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

pub fn implementation_snapshot_dir(
    root: &Path,
    slug: &str,
    plan_revision_id: &str,
) -> io::Result<PathBuf> {
    resolve_exec_directory(
        root,
        &[
            ".exec",
            GOALS_DIR,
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
pub fn materialize_implementation_snapshot(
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

pub fn plan_notes_path(root: &Path, slug: &str) -> PathBuf {
    root.join(".exec")
        .join(GOALS_DIR)
        .join(slug)
        .join("notes.md")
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
pub fn write_plan_notes(root: &Path, slug: &str, body: &str) -> Result<(), ServiceError> {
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
pub fn read_working_plan_bytes(root: &Path, slug: &str) -> Result<Option<Vec<u8>>, ServiceError> {
    match read_bounded(&materialized_plan_path(root, slug), MAX_BODY_BYTES as u64) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) if error.kind() == io::ErrorKind::InvalidData => Err(invalid_request()),
        Err(_) => Err(disk_error()),
    }
}
