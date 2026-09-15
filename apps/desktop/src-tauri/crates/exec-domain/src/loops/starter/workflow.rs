use super::caches::{disk_allows_a_workspace, seed_dependency_caches};
use super::locks::{now_ms, LeaseGuard, WorkspaceFileLock};
use super::provision::{provision_worktree, worktree_is_usable};
use super::report_commit::commit_report;
use super::reuse::refresh_workspace;
use super::settlement::{trigger_label, Settlement};
use crate::loops::report;
use crate::paths::{allocate_worktree_path, VisibleRoots};
use crate::store::loops::ClaimedJob;
use crate::store::{Store, Thread, ThreadKind};
use std::{path::PathBuf, sync::Arc};

pub async fn prepare_holding_workspace(
    visible: VisibleRoots,
    store: Arc<Store>,
    user_id: String,
    job: ClaimedJob,
) -> Settlement {
    let guard = LeaseGuard::start(
        store.clone(),
        job.run.id.clone(),
        job.worker_id.clone(),
        job.fence,
    );

    let lookup_store = store.clone();
    let lookup_user = user_id.clone();
    let project_id = job.run.project_id.clone();
    let project = match tokio::task::spawn_blocking(move || {
        lookup_store.repository(&lookup_user, &project_id)
    })
    .await
    {
        Ok(Ok(Some(project))) => project,
        // The Project was removed while this Run waited. A person has to point
        // Exec at it again; retrying cannot help.
        Ok(Ok(None)) => return Settlement::Blocked("project_unavailable"),
        _ => return Settlement::Requeue("project_lookup_failed"),
    };

    // The reservation is written before any Git work so a retry recovers the
    // same identity instead of inferring ownership from a directory that
    // happens to exist. The identity belongs to the Loop, not to this Run: its
    // Runs are sequential by construction, so they share one workspace and
    // everything in it that Git does not track.
    let proposed_thread = crate::store::loops::loop_workspace_thread_id(&job.run.loop_id);
    let reserve_store = store.clone();
    let reserve_loop = job.run.loop_id.clone();
    let reserve_run = job.run.id.clone();
    let reserve_thread = proposed_thread.clone();
    // Both layers of this result matter. The outer one is whether the blocking
    // task ran; the inner one is whether the database accepted the reservation.
    // Treating a refused write as success would create a worktree that nothing
    // durable claims ownership of.
    let Ok(Ok(identity)) = tokio::task::spawn_blocking(move || {
        reserve_store.reserve_loop_workspace(
            &reserve_loop,
            &reserve_run,
            &reserve_thread,
            &reserve_thread,
            job.fence,
            now_ms(),
        )
    })
    .await
    else {
        return Settlement::Requeue("workspace_reservation_failed");
    };
    let thread_id = identity.thread_id;
    let branch = identity.branch_name;

    if !guard.holds_claim() {
        return Settlement::Requeue("claim_lost");
    }

    let worktree_path = allocate_worktree_path(&visible, &project.name, &project.id, &thread_id);
    let repository_path = PathBuf::from(&project.path);

    // Nothing below this line may touch the workspace without holding the
    // lock, and the lock is held until this task returns. It is what makes the
    // exclusion survive a crash: a Git process left running by a killed Exec
    // still holds it, so the restarted Exec waits instead of removing the
    // directory out from under it.
    let Some(_workspace) = WorkspaceFileLock::acquire(&worktree_path) else {
        return Settlement::Requeue("workspace_busy");
    };

    let existing_store = store.clone();
    let existing_user = user_id.clone();
    let existing_thread = thread_id.clone();
    let recorded = matches!(
        tokio::task::spawn_blocking(move || {
            existing_store.thread(&existing_user, &existing_thread)
        })
        .await,
        Ok(Ok(Some(_)))
    );
    // A recorded Thread is a claim, not a workspace. The directory can have
    // been deleted, emptied, or replaced since it was written, and skipping
    // provisioning on the strength of the row alone is how a Run reports
    // "workspace ready" over an ordinary folder that no Git command recognizes.
    let reusable = recorded
        && worktree_is_usable(
            &repository_path,
            &worktree_path,
            &branch,
            &guard.cancellation(),
        )
        .await;

    if reusable {
        match refresh_workspace(
            &repository_path,
            &worktree_path,
            &branch,
            &project.base_branch,
            &guard.cancellation(),
        )
        .await
        {
            Ok(()) => {}
            Err(settlement) => return settlement,
        }
    } else {
        // A fresh checkout is the one moment disk is actually consumed, so it
        // is the one moment worth asking whether there is any.
        if let Err(settlement) = disk_allows_a_workspace(&worktree_path) {
            return settlement;
        }
        match provision_worktree(
            &repository_path,
            &worktree_path,
            &branch,
            &project.base_branch,
            &guard.cancellation(),
        )
        .await
        {
            Ok(()) => {}
            Err(settlement) => return settlement,
        }
        // Free on a filesystem that can share blocks, and the difference
        // between a workspace something can work in and one that has to
        // rebuild a gigabyte of dependencies first.
        seed_dependency_caches(&repository_path, &worktree_path, &guard.cancellation()).await;
        let now = chrono::Utc::now().timestamp();
        let thread = Thread {
            id: thread_id.clone(),
            repository_id: Some(project.id.clone()),
            kind: ThreadKind::Repository,
            title: job.run.name.clone(),
            branch: branch.clone(),
            worktree_path: worktree_path.to_string_lossy().into_owned(),
            last_active: now,
            pinned: false,
            created_at: now,
            updated_at: now,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        let insert_store = store.clone();
        let insert_user = user_id.clone();
        let insert_existing = recorded;
        if !matches!(
            tokio::task::spawn_blocking(move || {
                if insert_existing {
                    // The row survived a workspace that did not. Re-point it at
                    // what was just created rather than leaving a claim on a
                    // directory that no longer exists.
                    insert_store.upsert_thread(&insert_user, &thread)
                } else {
                    insert_store.insert_thread(&insert_user, &thread)
                }
            })
            .await,
            Ok(Ok(()))
        ) {
            return Settlement::Requeue("workspace_record_failed");
        }
    }

    if !guard.holds_claim() {
        return Settlement::Requeue("claim_lost");
    }

    let relative = report::relative_path(&job.run.loop_id, &job.run.id);
    let body = report::render(&report::ReportSubject {
        loop_id: &job.run.loop_id,
        run_id: &job.run.id,
        loop_name: &job.run.name,
        objective: &job.objective,
        trigger: trigger_label(&job),
        // Fixed on the Run row before any filesystem work, so a retry writes the
        // same bytes rather than a report that drifts every attempt.
        started_at_ms: job.report_timestamp_ms,
        max_run_seconds: job.run.max_run_seconds,
    });
    // Into the Run's own worktree, where it will be committed and where a later
    // Run of this Loop, or a coding agent working in the repository, will find
    // it beside the rest of `.exec`.
    let mut record = match report::write(&worktree_path, &relative, &body) {
        Ok(record) => record,
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            return Settlement::Blocked("filesystem_permission_required")
        }
        Err(_) => return Settlement::Requeue("report_write_failed"),
    };

    // Committing the report on the Run's own branch is what makes it outlive
    // the directory it was written in. Until it is committed, reclaiming the
    // workspace would destroy the only copy, which is why nothing may reclaim
    // an uncommitted one. Nothing is pushed and no other branch is touched:
    // this is a local commit on a branch created for this Run.
    //
    // Failure is not a failed Run. The report exists on disk either way, and
    // the absent commit is recorded rather than pretended: the reader falls
    // back to the file, and the reaper leaves the workspace alone.
    record.commit_sha = commit_report(&worktree_path, &relative, &job, &guard.cancellation()).await;

    let settle_store = store.clone();
    let settle_user = user_id.clone();
    let settle_run = job.run.id.clone();
    let settle_worker = job.worker_id.clone();
    match tokio::task::spawn_blocking(move || {
        settle_store.settle_loop_run_ready(
            &settle_user,
            &settle_run,
            &settle_worker,
            job.fence,
            &record,
            now_ms(),
        )
    })
    .await
    {
        // False means the claim moved on while this worker was finishing. The
        // work it did is still valid and idempotent; the new owner will find it.
        Ok(Ok(true)) => Settlement::Ready,
        Ok(Ok(false)) => Settlement::Requeue("claim_lost"),
        _ => Settlement::Requeue("settlement_failed"),
    }
}
