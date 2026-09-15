use std::io;
use std::path::Path;

use exec_domain::cloud_api::plans::ingest_ai_review;
use exec_domain::exec::{
    disk_error, read_bounded, registered_plan_root, reviews_dir, valid_bounded_id, valid_slug,
    validate_ai_review, AIProposalResult, MAX_AI_REVIEW_BYTES, MAX_BODY_BYTES,
};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::to_json;
use super::common::{authorized_root, invalid_request};
use crate::services::Services;

pub(super) fn prepare(
    services: &Services,
    user_id: String,
    args: PrepareArgs,
) -> Result<serde_json::Value, ServiceError> {
    let root = services.runtime.block_on(registered_plan_root(
        &args.slug,
        &args.run_id,
        args.worktree_path,
        services.store.clone(),
        user_id,
    ))?;
    to_json(
        &services
            .runtime
            .block_on(exec_domain::exec::prepare_plan_review_output(
                root,
                args.slug,
                args.run_id,
            ))?,
    )
}

pub(super) fn read_proposal(
    services: &Services,
    user_id: String,
    args: ProposalArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_slug(&args.slug) || !valid_bounded_id(&args.proposal_id) {
        return Err(invalid_request());
    }
    let root = authorized_root(services, args.worktree_path.clone(), user_id)?;
    let path = reviews_dir(&root, &args.slug, false)
        .map_err(|_| disk_error())?
        .join(format!("{}.proposed.md", args.proposal_id));
    let bytes = read_bounded(&path, MAX_BODY_BYTES as u64).map_err(|_| disk_error())?;
    let body = String::from_utf8(bytes).map_err(|_| invalid_request())?;
    if body.trim().is_empty() {
        return Err(invalid_request());
    }
    to_json(&AIProposalResult { body })
}

pub(super) fn ingest(
    services: &Services,
    user_id: String,
    args: IngestArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_slug(&args.slug)
        || !valid_bounded_id(&args.run_id)
        || !valid_bounded_id(&args.plan_revision_id)
        || args.plan_digest.len() != 64
        || !args
            .plan_digest
            .chars()
            .all(|character| character.is_ascii_hexdigit())
        || args.harness_id.len() > 128
        || args.model_id.len() > 256
    {
        return Err(invalid_request());
    }
    let root = authorized_root(services, args.worktree_path.clone(), user_id)?;
    match read_review(&root, &args) {
        Ok((verdict, comments)) => services.runtime.block_on(ingest_ai_review(
            services.cloud.as_ref(),
            &args.organization_id,
            &args.plan_id,
            &args.run_id,
            &args.plan_revision_id,
            &args.harness_id,
            &args.model_id,
            "succeeded",
            "",
            &verdict,
            &comments,
            &format!("{}-succeeded", args.run_id),
        )),
        Err(reason) => {
            let _ = services.runtime.block_on(ingest_ai_review(
                services.cloud.as_ref(),
                &args.organization_id,
                &args.plan_id,
                &args.run_id,
                &args.plan_revision_id,
                &args.harness_id,
                &args.model_id,
                "failed",
                reason,
                "",
                &[],
                &format!("{}-failed", args.run_id),
            ));
            Err(ServiceError::new(
                "ai_review_invalid",
                "The AI review could not be verified. Run it again.",
                true,
            ))
        }
    }
}

fn read_review(
    root: &Path,
    args: &IngestArgs,
) -> Result<
    (
        String,
        Vec<exec_domain::cloud_api::plans::AIReviewCommentPayload>,
    ),
    &'static str,
> {
    let path = reviews_dir(root, &args.slug, false)
        .map_err(|_| "output_unreadable")?
        .join(format!("{}.json", args.run_id));
    let bytes = read_bounded(&path, MAX_AI_REVIEW_BYTES).map_err(|error| {
        if error.kind() == io::ErrorKind::InvalidData {
            "output_too_large"
        } else {
            "output_unreadable"
        }
    })?;
    validate_ai_review(
        &bytes,
        &args.plan_revision_id,
        &args.plan_digest,
        &args.harness_id,
        &args.model_id,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct PrepareArgs {
    pub(super) slug: String,
    pub(super) run_id: String,
    pub(super) worktree_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct ProposalArgs {
    pub(super) slug: String,
    pub(super) proposal_id: String,
    pub(super) worktree_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct IngestArgs {
    pub(super) organization_id: String,
    pub(super) plan_id: String,
    pub(super) slug: String,
    pub(super) run_id: String,
    pub(super) worktree_path: String,
    pub(super) harness_id: String,
    pub(super) model_id: String,
    pub(super) plan_revision_id: String,
    pub(super) plan_digest: String,
}
