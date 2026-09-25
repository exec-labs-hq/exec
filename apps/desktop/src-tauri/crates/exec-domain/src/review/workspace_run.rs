//! Workspace reviewer execution and result validation.

use super::*;

/// Run one workspace reviewer from session admission to durable settlement.
pub(super) async fn drive_workspace_run(
    coordinator: Arc<ReviewCoordinator>,
    context: WorkspaceRunContext,
    reviewer: ReviewerSelection,
    comment_limit: usize,
    // Fired by Stop. Registered by the batch before this task existed, so a
    // Stop pressed during admission is already waiting here.
    stop_rx: oneshot::Receiver<()>,
) {
    let run_directory = context.paths.run(&reviewer.run_id);

    let mut watcher: Option<UnboundedReceiver<ReviewSessionSignal>> = None;
    // The working directory is the reviewer's own run directory, never the
    // repository. Its source export, patch, and metadata sit inside it, and
    // nothing above it is reachable through anything it was given.
    let session = open_scoped_session(
        coordinator.runtime.clone(),
        context.user_id.clone(),
        context.batch_id.clone(),
        format!("review:{}", reviewer.run_id),
        run_directory.to_string_lossy().into_owned(),
        reviewer.harness_id.clone(),
        (reviewer.model_id != "default").then(|| reviewer.model_id.clone()),
        ScopedSessionKind::WorkspaceReview,
        Some(&mut watcher),
    )
    .await;
    let session_id = match session {
        Ok(ready) => ready.binding.session_id,
        Err(error) => {
            let reason = if error.code == "scoped_session_capacity" {
                ReviewReason::CapacityUnavailable
            } else {
                ReviewReason::HarnessUnavailable
            };
            settle_workspace_run(&coordinator, &context, &reviewer, Err(reason)).await;
            return;
        }
    };

    if !coordinator
        .store
        .start_workspace_review_run(&reviewer.run_id)
        .unwrap_or(false)
    {
        // Something already settled this run while its session was being
        // admitted - archiving the worktree, or reconciliation after a restart.
        // It keeps that outcome: late admission must not resurrect it. The
        // batch's export still has to go once nobody is reading it.
        let _ =
            close_scoped_session(coordinator.runtime.clone(), &context.user_id, &session_id).await;
        coordinator.forget(&reviewer.run_id);
        let _ = coordinator.store.forget_review_run(&reviewer.run_id);
        release_workspace_batch_if_idle(coordinator.clone(), context.clone()).await;
        emit_review(
            coordinator.events.as_ref(),
            ReviewChanged {
                scope: "workspace",
                scope_id: context.thread_id.clone(),
                batch_id: context.batch_id.clone(),
                run_id: Some(reviewer.run_id.clone()),
                phase: "settled",
            },
        );
        return;
    }
    emit_review(
        coordinator.events.as_ref(),
        ReviewChanged {
            scope: "workspace",
            scope_id: context.thread_id.clone(),
            batch_id: context.batch_id.clone(),
            run_id: Some(reviewer.run_id.clone()),
            phase: "running",
        },
    );

    let prompt = workspace_review_prompt(&context.tree_oid, &reviewer, comment_limit);
    let sent = send_scoped_session_text(
        coordinator.runtime.clone(),
        context.user_id.clone(),
        &context.batch_id,
        &session_id,
        prompt,
    )
    .await;
    let outcome = if sent.is_err() {
        Err(ReviewReason::SessionLost)
    } else {
        wait_for_turn(watcher, stop_rx).await
    };

    if matches!(
        outcome,
        Err(ReviewReason::Stopped) | Err(ReviewReason::TimedOut)
    ) {
        interrupt_scoped_session(coordinator.runtime.clone(), &context.user_id, &session_id).await;
    }
    // Close before reading. Until the session is proven closed the agent may
    // still be writing the very file we are about to validate.
    let closed =
        close_scoped_session(coordinator.runtime.clone(), &context.user_id, &session_id).await;

    let result = match (outcome, closed) {
        (_, Err(_)) => Err(ReviewReason::SessionLost),
        (Err(reason), _) => Err(reason),
        (Ok(()), Ok(())) => {
            read_workspace_result(&run_directory, &context, &reviewer, comment_limit).await
        }
    };
    settle_workspace_run(&coordinator, &context, &reviewer, result).await;
}

/// Read and validate one reviewer's result document.
pub(super) async fn read_workspace_result(
    run_directory: &Path,
    context: &WorkspaceRunContext,
    reviewer: &ReviewerSelection,
    comment_limit: usize,
) -> Result<Vec<WorkspaceReviewCommentInput>, ReviewReason> {
    let path = run_directory.join(output::RESULT_FILE);
    let tree_oid = context.tree_oid.clone();
    let harness_id = reviewer.harness_id.clone();
    let model_id = reviewer.model_id.clone();
    let changed_paths = context.changed_paths.clone();
    tokio::task::spawn_blocking(move || {
        let metadata = std::fs::symlink_metadata(&path).map_err(|_| ReviewReason::OutputInvalid)?;
        // A link where a result should be is a reviewer pointing this process at
        // a file it chose, so the shape is refused rather than followed.
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(ReviewReason::OutputInvalid);
        }
        if metadata.len() > output::MAX_RESULT_BYTES {
            return Err(ReviewReason::OutputTooLarge);
        }
        let bytes = std::fs::read(&path).map_err(|_| ReviewReason::OutputInvalid)?;
        output::validate_workspace_result(
            &bytes,
            &output::WorkspaceExpectation {
                tree_oid: &tree_oid,
                harness_id: &harness_id,
                model_id: &model_id,
                comment_limit,
                changed_paths: &changed_paths,
            },
        )
        .map_err(|refusal| match refusal {
            output::OutputRefusal::IdentityMismatch => ReviewReason::InputMismatch,
            output::OutputRefusal::TooManyComments => ReviewReason::OutputTooLarge,
            _ => ReviewReason::OutputInvalid,
        })
    })
    .await
    .unwrap_or(Err(ReviewReason::OutputInvalid))
}

/// Store one workspace run's terminal outcome, then erase its raw input.
///
/// The export exists only for the duration of the review that reads it. Once
/// the last reviewer in a batch settles, the whole batch directory and its Git
/// pin go, because keeping a copy of someone's source code around after the
/// question has been answered is not something a review needs.
pub(super) async fn settle_workspace_run(
    coordinator: &Arc<ReviewCoordinator>,
    context: &WorkspaceRunContext,
    reviewer: &ReviewerSelection,
    result: Result<Vec<WorkspaceReviewCommentInput>, ReviewReason>,
) {
    coordinator.forget(&reviewer.run_id);
    let stored = match &result {
        Ok(comments) => coordinator.store.settle_workspace_review_run(
            &reviewer.run_id,
            "succeeded",
            None,
            comments,
        ),
        Err(reason) => coordinator.store.settle_workspace_review_run(
            &reviewer.run_id,
            reason.run_state(),
            Some(reason.as_str()),
            &[],
        ),
    };
    // A refused ingest - an over-quota reviewer, for instance - must still reach
    // a terminal state, or its batch reads as running forever.
    if stored.is_err() {
        let _ = coordinator.store.settle_workspace_review_run(
            &reviewer.run_id,
            "failed",
            Some(ReviewReason::OutputInvalid.as_str()),
            &[],
        );
    }
    // The journal row is retired only if the export and pin behind it are
    // actually gone. A cleanup that failed still owes the person a deletion,
    // and the row is the only thing that remembers to attempt it again.
    if release_workspace_batch_if_idle(coordinator.clone(), context.clone()).await {
        let _ = coordinator.store.forget_review_run(&reviewer.run_id);
    }
    emit_review(
        coordinator.events.as_ref(),
        ReviewChanged {
            scope: "workspace",
            scope_id: context.thread_id.clone(),
            batch_id: context.batch_id.clone(),
            run_id: Some(reviewer.run_id.clone()),
            phase: "settled",
        },
    );
}
