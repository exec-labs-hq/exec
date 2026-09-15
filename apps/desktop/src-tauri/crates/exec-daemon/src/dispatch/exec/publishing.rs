use std::path::Path;

use exec_domain::cloud_api::plans::confirm_plan;
use exec_domain::exec::{confirm_payload, prepare, PublishDocument, PublishResult, PublishSubPlan};
use exec_domain::git::planning_base_stamp;
use exec_domain::reliability::ServiceError;
use exec_domain::store::LocalPlanRevision;
use serde::Deserialize;

use super::super::support::to_json;
use super::common::{internal, invalid_request, next_revision_id};
use crate::services::Services;

pub(super) fn publish(
    services: &Services,
    user_id: String,
    args: PublishArgs,
) -> Result<serde_json::Value, ServiceError> {
    if args.plan_id.trim().is_empty() {
        return Err(invalid_request());
    }
    let (prepared, aggregate_digest) = prepare(args.documents, &args.sub_plans)?;
    let plan_document = prepared
        .iter()
        .find(|document| document.kind == "plan" && document.logical_path == "plan.md")
        .ok_or_else(invalid_request)?;
    if prepared
        .iter()
        .filter(|document| document.kind == "plan")
        .count()
        != 1
    {
        return Err(invalid_request());
    }
    let draft = services
        .store
        .plan_draft(&user_id, &args.plan_id)
        .map_err(internal)?
        .ok_or_else(|| {
            ServiceError::new(
                "conflict",
                "The local draft is missing. Save it again before confirming.",
                false,
            )
        })?;
    if draft.digest != args.expected_working_digest || draft.body != plan_document.body {
        return Err(ServiceError::new(
            "conflict",
            "The plan changed. Review the latest version before confirming.",
            false,
        ));
    }
    let repository = services
        .store
        .repository(&user_id, &args.repository_id)
        .map_err(internal)?
        .ok_or_else(invalid_request)?;
    let (base_commit, planned_against_commit, working_tree_dirty) = services.runtime.block_on(
        planning_base_stamp(Path::new(&repository.path), &repository.base_branch),
    )?;
    let plan_revision_id = next_revision_id();
    let tree_hash = aggregate_digest.clone();
    let mut payload = confirm_payload(
        &plan_revision_id,
        &aggregate_digest,
        &tree_hash,
        &prepared,
        &args.sub_plans,
    );
    if let Some(object) = payload.as_object_mut() {
        object.insert("baseBranch".into(), repository.base_branch.clone().into());
        object.insert("baseCommit".into(), base_commit.clone().into());
        object.insert(
            "plannedAgainstCommit".into(),
            planned_against_commit.clone().into(),
        );
        object.insert("workingTreeDirty".into(), working_tree_dirty.into());
    }
    let revision = LocalPlanRevision {
        revision_id: plan_revision_id.clone(),
        aggregate_digest: aggregate_digest.clone(),
        tree_hash: tree_hash.clone(),
        documents_json: serde_json::to_string(&payload["members"])
            .map_err(|_| ServiceError::internal())?,
        sub_plans_json: serde_json::to_string(&payload["subPlans"])
            .map_err(|_| ServiceError::internal())?,
        base_branch: Some(repository.base_branch),
        base_commit: Some(base_commit),
        planned_against_commit: Some(planned_against_commit),
        working_tree_dirty,
    };
    services
        .store
        .save_local_plan_revision(&user_id, &args.plan_id, &revision)
        .map_err(internal)?;
    let (indexed, index_error) = match services.runtime.block_on(confirm_plan(
        services.cloud.as_ref(),
        &args.organization_id,
        &args.plan_id,
        payload,
    )) {
        Ok(_) => (true, None),
        Err(error) => (false, Some(error.code)),
    };
    to_json(&PublishResult {
        plan_revision_id,
        aggregate_digest,
        tree_hash,
        indexed,
        index_error,
    })
}

pub(super) fn reindex(
    services: &Services,
    user_id: String,
    args: ReindexArgs,
) -> Result<serde_json::Value, ServiceError> {
    let revision = services
        .store
        .latest_local_plan_revision(&user_id, &args.plan_id)
        .map_err(internal)?
        .ok_or_else(|| {
            ServiceError::new(
                "plan_revision_unavailable",
                "Confirm this plan again.",
                true,
            )
        })?;
    let payload = serde_json::json!({
        "planRevisionId": revision.revision_id,
        "aggregateDigest": revision.aggregate_digest,
        "treeHash": revision.tree_hash,
        "members": serde_json::from_str::<serde_json::Value>(&revision.documents_json)
            .map_err(|_| ServiceError::internal())?,
        "subPlans": serde_json::from_str::<serde_json::Value>(&revision.sub_plans_json)
            .map_err(|_| ServiceError::internal())?,
        "baseBranch": revision.base_branch,
        "baseCommit": revision.base_commit,
        "plannedAgainstCommit": revision.planned_against_commit,
        "workingTreeDirty": revision.working_tree_dirty,
    });
    let (indexed, index_error) = match services.runtime.block_on(confirm_plan(
        services.cloud.as_ref(),
        &args.organization_id,
        &args.plan_id,
        payload,
    )) {
        Ok(_) => (true, None),
        Err(error) => (false, Some(error.code)),
    };
    to_json(&PublishResult {
        plan_revision_id: revision.revision_id,
        aggregate_digest: revision.aggregate_digest,
        tree_hash: revision.tree_hash,
        indexed,
        index_error,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct PublishArgs {
    pub(super) organization_id: String,
    pub(super) plan_id: String,
    pub(super) repository_id: String,
    pub(super) expected_working_digest: String,
    pub(super) documents: Vec<PublishDocument>,
    pub(super) sub_plans: Vec<PublishSubPlan>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct ReindexArgs {
    pub(super) organization_id: String,
    pub(super) plan_id: String,
}
