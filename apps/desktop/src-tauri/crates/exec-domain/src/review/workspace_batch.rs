//! Workspace-review capture, admission, and launch.

use super::*;

/// Capture, export, record, and launch one workspace batch.
///
/// Emits exactly one terminal admission result. Every refusal erases the whole
/// batch first: a half-prepared export is not something a reviewer may be given,
/// and a pinned tree nobody is reading is a ref that outlives its reason.
pub(crate) async fn drive_workspace_batch(
    coordinator: Arc<ReviewCoordinator>,
    operation_id: String,
    request: WorkspaceAdmissionRequest,
) {
    let _ = coordinator
        .store
        .mark_review_admission_preparing(&operation_id);

    let roots = coordinator.private_roots.clone();
    let run_ids: Vec<String> = request
        .reviewers
        .iter()
        .map(|reviewer| reviewer.run_id.clone())
        .collect();
    // This record commits before capture touches Git or creates an export. A
    // failed cleanup remains discoverable after restart instead of becoming an
    // unowned ref beneath a directory that an orphan sweep has already erased.
    if coordinator
        .store
        .record_workspace_review_cleanup(
            &request.batch_id,
            &request.user_id,
            &request.thread_id,
            &coordinator.process_epoch,
        )
        .is_err()
    {
        let _ = settle_workspace_admission(
            &coordinator,
            &operation_id,
            &request,
            Some(capture::CaptureRefusal::Failed),
        );
        return;
    }
    // Held until every reviewer of this batch has registered. A batch whose
    // reviewers are still reading - or whose export is still being written -
    // must never be reclaimed to make room for another one.
    let preparation = coordinator.begin_preparing(&request.batch_id);
    let live = coordinator.live_batch_ids();
    let cleanup_store = coordinator.store.clone();
    let cleanup_batch_id = request.batch_id.clone();

    // The previous review of this worktree, carried forward as data. Read
    // before capture, because a reviewer must be told what was already claimed
    // about this code before it is asked to look at it again.
    let previous = previous_workspace_review(&coordinator, &request);

    let prepared = match capture::prepare_workspace_review(
        capture::WorkspaceReviewCaptureRequest {
            worktree: &request.worktree_path,
            base_branch: &request.base_branch,
            roots: &roots,
            batch_id: &request.batch_id,
            run_ids: &run_ids,
            live_batches: &live,
            previous: previous.as_ref(),
        },
        move |tree_oid| {
            cleanup_store
                .set_workspace_review_cleanup_tree(&cleanup_batch_id, tree_oid)
                .map_err(|_| capture::CaptureRefusal::Failed)
        },
    )
    .await
    {
        Ok(prepared) => prepared,
        Err(refusal) => {
            let _ = discard_workspace_batch(
                &coordinator,
                Some(&request.worktree_path),
                &roots,
                &request.batch_id,
                None,
            )
            .await;
            let _ =
                settle_workspace_admission(&coordinator, &operation_id, &request, Some(refusal));
            return;
        }
    };
    // Checked against the captured range, which is what a reviewer is actually
    // handed: it includes committed branch work that a worktree status listing
    // does not show, so the renderer's preview is a courtesy and this is the
    // gate. Refusing here costs one capture and no provider turn.
    if !request.secrets_acknowledged
        && !secrets::flag(prepared.changed_paths.iter().map(String::as_str)).is_empty()
    {
        let _ = discard_workspace_batch(
            &coordinator,
            Some(&request.worktree_path),
            &roots,
            &request.batch_id,
            Some(&prepared.tree_oid),
        )
        .await;
        let _ = settle_workspace_admission(
            &coordinator,
            &operation_id,
            &request,
            Some(capture::CaptureRefusal::SecretPathsUnconfirmed),
        );
        return;
    }

    // The allotment is divided before any reviewer starts, so a reviewer that
    // finishes first cannot consume the budget its peers were promised.
    let limits = allocate_comment_limits(request.reviewers.len());
    let admission = WorkspaceReviewAdmission {
        batch_id: request.batch_id.clone(),
        user_id: request.user_id.clone(),
        thread_id: request.thread_id.clone(),
        repository_id: request.repository_id.clone(),
        base_commit: prepared.base_commit.clone(),
        head_commit: prepared.head_commit.clone(),
        tree_oid: prepared.tree_oid.clone(),
        changed_file_count: prepared.changed_file_count as i64,
        reviewers: request
            .reviewers
            .iter()
            .zip(limits.iter())
            .map(|(reviewer, limit)| {
                (
                    reviewer.run_id.clone(),
                    reviewer.harness_id.clone(),
                    reviewer.model_id.clone(),
                    *limit as i64,
                )
            })
            .collect(),
    };
    match coordinator.store.admit_workspace_review_with_journal(
        &operation_id,
        &coordinator.process_epoch,
        &admission,
    ) {
        Ok(true) => {}
        Ok(false) => {
            // Sign-out or reconciliation settled the admission before its
            // batch transaction began, so there are no domain runs to stop.
            let _ = discard_workspace_batch(
                &coordinator,
                Some(&request.worktree_path),
                &roots,
                &request.batch_id,
                Some(&prepared.tree_oid),
            )
            .await;
            return;
        }
        Err(_) => {
            let _ = discard_workspace_batch(
                &coordinator,
                Some(&request.worktree_path),
                &roots,
                &request.batch_id,
                Some(&prepared.tree_oid),
            )
            .await;
            let _ = settle_workspace_admission(
                &coordinator,
                &operation_id,
                &request,
                Some(capture::CaptureRefusal::Failed),
            );
            return;
        }
    }
    emit_review(
        coordinator.events.as_ref(),
        ReviewChanged {
            scope: "workspace",
            scope_id: request.thread_id.clone(),
            batch_id: request.batch_id.clone(),
            run_id: None,
            phase: "admitted",
        },
    );

    let changed_paths = Arc::new(prepared.changed_paths.clone());
    for (index, reviewer) in request.reviewers.iter().enumerate() {
        let context = WorkspaceRunContext {
            batch_id: request.batch_id.clone(),
            thread_id: request.thread_id.clone(),
            user_id: request.user_id.clone(),
            worktree_path: request.worktree_path.clone(),
            tree_oid: prepared.tree_oid.clone(),
            changed_paths: changed_paths.clone(),
            paths: prepared.paths.clone(),
        };
        // Registered before the task exists. Between admission and a spawned
        // task's first line, Stop must already have something to fire and disk
        // reclamation must already see this batch as one that is being read.
        let (stop_tx, stop_rx) = oneshot::channel();
        coordinator.register(
            &reviewer.run_id,
            &request.batch_id,
            &request.user_id,
            stop_tx,
        );
        let coordinator = coordinator.clone();
        let reviewer = reviewer.clone();
        let limit = limits[index];
        tokio::spawn(async move {
            drive_workspace_run(coordinator, context, reviewer, limit, stop_rx).await;
        });
    }
    // Every reviewer now holds the batch open in its own right.
    drop(preparation);
}
