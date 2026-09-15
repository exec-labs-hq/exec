use super::super::{send, CloudGateway, Request};

use super::models::{AIReviewBatchReviewer, AIReviewCommentPayload};
use super::validation::{
    bounded, mutation_headers, organization_id as validate_organization_id,
    plan_id as validate_plan_id, MAX_IDENTIFIER_BYTES,
};
use crate::reliability::ServiceError;

/// Admit one review submission of one to three reviewers.
///
/// The batch id is the idempotency key, so a retry after a lost response
/// returns the existing batch instead of charging every provider a second time.
/// The service assigns each run's comment allotment; the coordinator never
/// proposes one, because the ceiling belongs to the domain that stores comments.
pub async fn start_ai_review_batch(
    gateway: &dyn CloudGateway,
    organization_id: &str,
    plan_id: &str,
    batch_id: &str,
    plan_revision_id: &str,
    reviewers: &[AIReviewBatchReviewer],
) -> Result<serde_json::Value, ServiceError> {
    let org = validate_organization_id(organization_id)?;
    let id = validate_plan_id(plan_id)?;
    let batch = validate_plan_id(batch_id)?;
    let revision = validate_plan_id(plan_revision_id)?;
    for reviewer in reviewers {
        validate_plan_id(&reviewer.run_id)?;
        bounded(&reviewer.harness_id, MAX_IDENTIFIER_BYTES)?;
        bounded(&reviewer.model_id, 256)?;
    }
    let headers = mutation_headers(None, batch)?;
    send(
        gateway,
        Request::post(
            &["v1", "organizations", org, "plans", id, "ai-review-batches"],
            serde_json::json!({
                "batchId": batch,
                "planRevisionId": revision,
                "reviewers": reviewers,
            }),
        )?
        .with_headers(&headers),
    )
    .await
}

/// Record that a harness session was admitted for one already-queued run.
///
/// This is a compare-and-set on the service side, so a run that Stop or a
/// timeout settled while admission was in flight stays settled and this call
/// reports a refusal rather than resurrecting it.
pub async fn mark_ai_review_run_running(
    gateway: &dyn CloudGateway,
    organization_id: &str,
    plan_id: &str,
    run_id: &str,
) -> Result<serde_json::Value, ServiceError> {
    let org = validate_organization_id(organization_id)?;
    let id = validate_plan_id(plan_id)?;
    let run = validate_plan_id(run_id)?;
    let headers = mutation_headers(None, run)?;
    send(
        gateway,
        Request::post(
            &[
                "v1",
                "organizations",
                org,
                "plans",
                id,
                "ai-reviews",
                run,
                "start",
            ],
            serde_json::Value::Null,
        )?
        .with_headers(&headers),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn ingest_ai_review(
    gateway: &dyn CloudGateway,
    organization_id: &str,
    plan_id: &str,
    run_id: &str,
    plan_revision_id: &str,
    harness_id: &str,
    model_id: &str,
    state: &str,
    reason_code: &str,
    verdict: &str,
    comments: &[AIReviewCommentPayload],
    idempotency_key: &str,
) -> Result<serde_json::Value, ServiceError> {
    let org = validate_organization_id(organization_id)?;
    let id = validate_plan_id(plan_id)?;
    let run = validate_plan_id(run_id)?;
    let revision = validate_plan_id(plan_revision_id)?;
    bounded(harness_id, MAX_IDENTIFIER_BYTES)?;
    bounded(model_id, 256)?;
    let headers = mutation_headers(None, idempotency_key)?;
    send(
        gateway,
        Request::post(
            &["v1", "organizations", org, "plans", id, "ai-reviews"],
            serde_json::json!({
                "runId": run,
                "planRevisionId": revision,
                "harnessId": harness_id,
                "modelId": model_id,
                "state": state,
                "reasonCode": reason_code,
                "verdict": verdict,
                "comments": comments,
            }),
        )?
        .with_headers(&headers),
    )
    .await
}
