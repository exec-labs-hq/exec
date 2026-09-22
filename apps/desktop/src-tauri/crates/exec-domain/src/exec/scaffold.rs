//! Idempotent creation of the user-visible Exec workspace contract.

use super::file_channel::FILE_CHANNEL_IGNORE_RULE;
use super::*;

/// Add or refresh Exec's bounded managed block without modifying surrounding
/// user-authored content. A malformed marker pair is rejected rather than
/// guessed, because guessing could delete instructions the user relies on.
pub fn managed_document(existing: Option<&str>) -> Result<(String, bool), ServiceError> {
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
pub fn scaffold_repository(root: &Path) -> Result<bool, ServiceError> {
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
    fs::create_dir_all(exec_root.join(GOALS_DIR)).map_err(|_| disk_error())?;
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
        FILE_CHANNEL_IGNORE_RULE,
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
