//! Isolated worktree preparation before process launch.
use super::AdmittingAttempt;
use exec_domain::store::Store;
use std::path::Path;

pub(super) fn maybe_seed_worktree(
    store: &Store,
    worktrees_root: Option<&Path>,
    attempt: &mut AdmittingAttempt,
) -> Result<(), &'static str> {
    let Some(root) = worktrees_root else {
        return Ok(());
    };
    let Ok(parent_wt) = store.orchestration_parent_worktree(&attempt.run_id) else {
        return Ok(());
    };
    let parent_path = Path::new(&parent_wt);
    if !parent_path.join(".git").exists() {
        return Ok(());
    }
    let slot_index = attempt
        .port_offset
        .map(|off| ((off.saturating_sub(10)) / 10) as u8)
        .unwrap_or(0);
    let visible_roots = exec_domain::paths::VisibleRoots {
        root: root.to_path_buf(),
        repositories: root.join("repositories"),
        worktrees: root.to_path_buf(),
        drafts: root.join("drafts"),
        memory: root.join("memory"),
    };
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "worktree_create_failed")?;
    let created = rt
        .block_on(
            exec_domain::orchestration::worktree_swarm::create_rsi_child_worktree(
                &exec_domain::orchestration::worktree_swarm::RsiWorktreeSpec {
                    visible_roots: &visible_roots,
                    parent_worktree: parent_path,
                    run_id: &attempt.run_id,
                    worker_id: &attempt.worker_id,
                    slot_index,
                    base_commit_sha: attempt.base_commit_sha.as_deref(),
                },
            ),
        )
        .map_err(|_| "worktree_create_failed")?;
    let path_str = created.child_worktree_path.to_string_lossy().into_owned();
    store
        .orchestration_record_seeded(
            &attempt.worker_id,
            attempt.generation,
            &path_str,
            &created.base_commit_sha,
            &created.seed_commit_sha,
        )
        .map_err(|_| "stale_attempt")?;
    attempt.child_worktree_path = Some(path_str);
    Ok(())
}
