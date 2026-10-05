use super::*;

/// Recover only the original location recorded for this exact archive generation.
pub(super) fn receipt_path(
    private: &PrivateRoots,
    repository: &Repository,
    thread: &Thread,
) -> Result<String, ServiceError> {
    if crate::paths::safe_path_component(&thread.id) != thread.id {
        return Err(conflict());
    }
    let families = std::fs::read_dir(&private.archived).map_err(|_| conflict())?;
    let mut found: Option<String> = None;
    for (index, family) in families.enumerate() {
        if index >= 10_000 {
            return Err(conflict());
        }
        let family = family.map_err(|_| conflict())?;
        if !family.file_type().map_err(|_| conflict())?.is_dir() {
            continue;
        }
        let file = family.path().join(format!("{}.json", thread.id));
        let Some(receipt) = super::archive_recovery::read_receipt(&file)? else {
            continue;
        };
        if receipt.thread_id != thread.id || receipt.repository_id != repository.id {
            return Err(conflict());
        }
        // Renaming a project and archiving again leaves the old family receipt.
        // Older snapshots cannot supply a path or block the current generation.
        if Some(receipt.archive_commit.as_str()) != thread.archive_commit.as_deref()
            || Some(receipt.archived_at) != thread.archived_at
        {
            continue;
        }
        if receipt.branch != thread.branch
            || receipt.archive_ref != format!("refs/exec-archive-heads/{}", thread.id)
        {
            return Err(conflict());
        }
        if found
            .as_ref()
            .is_some_and(|path| *path != receipt.worktree_path)
        {
            return Err(conflict());
        }
        found = Some(receipt.worktree_path);
    }
    found.filter(|path| !path.is_empty()).ok_or_else(conflict)
}

fn conflict() -> ServiceError {
    safe_error("archive_conflict", "The original archive location could not be verified. Its files and history have been kept.", false)
}
