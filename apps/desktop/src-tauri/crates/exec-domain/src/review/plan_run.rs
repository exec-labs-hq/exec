//! One plan-reviewer's session lifecycle.

use super::*;

/// Run one reviewer from session admission to durable terminal settlement.
///
/// Exactly one terminal outcome is delivered. Whichever of a completed turn,
/// the deadline, and Stop happens first decides it; the others only close
/// resources.
#[allow(clippy::too_many_arguments)]
pub(super) async fn drive_plan_run(
    coordinator: Arc<ReviewCoordinator>,
    batch_id: String,
    context: PlanRunContext,
    reviewer: ReviewerSelection,
    comment_limit: usize,
    // Fired by Stop. Registered by the batch before this task existed, so a
    // Stop pressed during admission is already waiting here.
    stop_rx: oneshot::Receiver<()>,
) {
    let mut watcher: Option<UnboundedReceiver<ReviewSessionSignal>> = None;
    let session = open_plan_session(
        coordinator.runtime.clone(),
        context.user_id.clone(),
        context.plan_id.clone(),
        None,
        reviewer.harness_id.clone(),
        (reviewer.model_id != "default").then(|| reviewer.model_id.clone()),
        Some(&mut watcher),
    )
    .await;
    let session_id = match session {
        Ok(ready) => ready.binding.session_id,
        Err(error) => {
            // Capacity and readiness are different refusals with different
            // recovery, so they keep different reason codes.
            let reason = if error.code == "plan_session_capacity" {
                ReviewReason::CapacityUnavailable
            } else {
                ReviewReason::HarnessUnavailable
            };
            return settle_plan_run(&coordinator, &batch_id, &context, &reviewer, Err(reason))
                .await;
        }
    };

    // The durable run leaves `queued` only once a session exists. A run the
    // person stopped while admission was in flight stays stopped, and this
    // refusal is what tells us not to start its turn.
    if mark_ai_review_run_running(
        coordinator.cloud.as_ref(),
        &context.organization_id,
        &context.plan_id,
        &reviewer.run_id,
    )
    .await
    .is_err()
    {
        let _ =
            close_plan_session(coordinator.runtime.clone(), &context.user_id, &session_id).await;
        // Settle rather than walk away. The refusal may be the run's own Stop,
        // in which case the service's compare-and-set keeps that outcome, or it
        // may be an unreachable service, in which case an unsettled run would
        // sit at `queued` until a sweep noticed it a quarter of an hour later.
        // Both are answered by attempting exactly one idempotent settlement.
        return settle_plan_run(
            &coordinator,
            &batch_id,
            &context,
            &reviewer,
            Err(ReviewReason::Interrupted),
        )
        .await;
    }
    emit_review(
        coordinator.events.as_ref(),
        ReviewChanged {
            scope: "plan",
            scope_id: context.plan_id.clone(),
            batch_id: batch_id.clone(),
            run_id: Some(reviewer.run_id.clone()),
            phase: "running",
        },
    );

    let prompt = plan_review_prompt(
        &context.slug,
        &context.plan_revision_id,
        &context.plan_digest,
        &context.relative_path,
        &reviewer.harness_id,
        &reviewer.model_id,
        comment_limit,
    );
    let sent = send_plan_session_text(
        coordinator.runtime.clone(),
        context.user_id.clone(),
        &context.plan_id,
        &session_id,
        prompt,
    )
    .await;

    let outcome = if sent.is_err() {
        Err(ReviewReason::SessionLost)
    } else {
        wait_for_turn(watcher, stop_rx).await
    };

    // Close before reading. Until the session is proven closed the agent may
    // still be writing the very file we are about to validate.
    if matches!(
        outcome,
        Err(ReviewReason::Stopped) | Err(ReviewReason::TimedOut)
    ) {
        interrupt_plan_session(coordinator.runtime.clone(), &context.user_id, &session_id).await;
    }
    let closed =
        close_plan_session(coordinator.runtime.clone(), &context.user_id, &session_id).await;

    let result = match (outcome, closed) {
        // A session that would not close is not a completed review: the agent
        // may still write, so nothing behind it may be trusted.
        (_, Err(_)) => Err(ReviewReason::SessionLost),
        (Err(reason), _) => Err(reason),
        (Ok(()), Ok(())) => {
            match exec::read_plan_review_output(
                context.root.clone(),
                context.slug.clone(),
                reviewer.run_id.clone(),
                exec::PlanReviewExpectation {
                    plan_revision_id: context.plan_revision_id.clone(),
                    plan_digest: context.plan_digest.clone(),
                    harness_id: reviewer.harness_id.clone(),
                    model_id: reviewer.model_id.clone(),
                    comment_limit,
                },
            )
            .await
            {
                Ok(output) => Ok(output),
                Err(code) => Err(ReviewReason::from_validation(code)),
            }
        }
    };

    settle_plan_run(&coordinator, &batch_id, &context, &reviewer, result).await;
}
